import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';
import {QuickMenuToggle, QuickSettingsMenu, QuickToggle} from 'resource:///org/gnome/shell/ui/quickSettings.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {tapKey} from '../interactionPerf.js';
import {
    allocatedBounds,
    bouncerKeyboardDevice,
    featureReady,
    graphicsMemoryGrowth,
    log,
    mode,
    motionPreferenceSettled,
    paintFrame,
    poll,
    probeDesktop,
    probeScale,
    qsPointer,
    qsPointerDevice,
    qsTouchscreen,
    setQsTouchscreen,
    shellErrorsSince,
    shellLogOffset,
    shot,
    stageViewWarningsSince,
    wait,
} from '../common.js';

// Spec 25: the shader's visible rectangle, rather than the panel's allocation,
// is the geometry to trace. The allocation must stay at its final size throughout.
async function shadeReveals(ext, check) {
    await probeScale(check);
    // Let the scale change's dynamic color apply and greeter export finish before the first timed open.
    await ext.stateObj._features.get('dynamic-color')?.whenIdle();
    await paintFrame();
    // After a scale change, each ClutterText relayouts on its first frame at the new
    // resource scale, inside the stage-view update (Clutter itself, no JS frame):
    // "Can't update stage views" up the QS grid once. Paint QS once before counting.
    const warmQs = Main.panel.statusArea.quickSettings.menu;
    warmQs.open({animate: false});
    await paintFrame();
    await paintFrame();
    warmQs.close({animate: false});
    await wait(80);
    const logStart = shellLogOffset();
    const {MotionTrace} = await import(`file://${ext.path}/lib/motionTrace.js`);
    const animation = St.Settings.get();
    const factor = animation.slow_down_factor;
    const motionSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.a11y.interface'});
    await motionPreferenceSettled(ext);
    const reduced = motionSettings.get_value('reduced-motion');
    const menus = [
        ['qs', ext.stateObj._features.get('quick-settings'), 4],
        ['tray', ext.stateObj._features.get('notifications'), 3],
    ];
    const until = async (label, predicate) => {
        for (let i = 0; i < 160 && !predicate(); i++)
            await wait(10);
        check(`shade: ${label}`, predicate());
    };
    const swipe = (pull, fingers, phase, dy = 0) => pull._onSwipe({
        type: () => Clutter.EventType.TOUCHPAD_SWIPE,
        get_touchpad_gesture_finger_count: () => fingers,
        get_gesture_phase: () => phase,
        get_gesture_motion_delta: () => [0, dy],
    });
    const phase = Clutter.TouchpadGesturePhase;
    // The panel-menu feature owns the controllers (created on a menu's first
    // open) and the power-saver watch; features keep only a configuration handle.
    const {ShadeReveal, getShadeReveal} = await import(`file://${ext.path}/lib/shadeReveal.js`);
    const power = ext.stateObj._features.get('panel-menu-reveal')._power;
    try {
        for (const [name, feature, fingers] of menus) {
            const menu = feature._menu ?? feature._panel.menu;
            const pull = feature._pullDown;
            const powerSaver = power.active;
            power.active = false;
            menu.open({animate: false});
            menu.close({animate: false});
            await wait(80);
            const reveal = getShadeReveal(menu);
            check(`shade: ${name} controller created on open`, !!reveal);
            if (!reveal) {
                power.active = powerSaver;
                continue;
            }
            const trace = new MotionTrace({path: ext.path, markers: ['shade.reveal', 'shade.settled']});
            trace.watch('shade', menu.box, () => ({
                height: reveal.visibleHeight,
                width: reveal.visible?.width ?? menu.box.width,
                opacity: Math.round(255 * (reveal.visible?.opacity ?? 1)),
                progress: reveal.progress, radius: reveal.visible?.radius,
                fullHeight: reveal._height || reveal._allocation.rect?.height,
                fullWidth: reveal._width || reveal._allocation.rect?.width,
                timelineCount: reveal._timeline ? 1 : 0,
                pending: !!(reveal._paintId || reveal._startId || reveal._doneId),
            }));
            const samples = [];
            const owner = {};
            let scenario = '';
            let began = 0;
            global.stage.connectObject('after-paint', () => {
                if (!scenario)
                    return;
                if (reveal._timeline && !began)
                    began = GLib.get_monotonic_time();
                if (began) {
                    samples.push({scenario, ms: (GLib.get_monotonic_time() - began) / 1000,
                        progress: reveal.progress, height: reveal.visibleHeight,
                        width: reveal.visible?.width, opacity: reveal.visible?.opacity,
                        allocated: menu.box.height, full: reveal._height || reveal._allocation.rect?.height,
                        top: menu._boxPointer.get_transformed_position()[1]});
                }
            }, owner);
            const run = async (label, action, film = false) => {
                scenario = label;
                began = 0;
                trace.mark('shade.reveal', {shade: name, action: label});
                const actionResult = action();
                if (film) {
                    let frame = 0;
                    do {
                        await shot(`${name}-reveal-${label}-${String(frame++).padStart(3, '0')}`, global.stage, 0);
                        await wait(35);
                    } while (reveal.running && frame < 40);
                }
                await actionResult;
                await until(`${name} ${label} settles`, () => !reveal.running);
                trace.mark('shade.settled', {shade: name, action: label});
                scenario = '';
            };
            try {
                trace.start(`shade-${name}`);
                animation.slow_down_factor = 1;
                await run('open', () => menu.open());
                await run('close', () => menu.close());
                for (const label of ['open', 'close']) {
                    const rows = samples.filter(row => row.scenario === label);
                    const sign = label === 'open' ? 1 : -1;
                    check(`shade: ${name} ${label} monotonic rectangle and opacity`, rows.length >= 3 &&
                        ['height', 'opacity', ...(name === 'qs' ? ['width'] : [])].every(key =>
                            rows.every((row, i) => !i || sign * (row[key] - rows[i - 1][key]) >= -0.5)));
                    check(`shade: ${name} ${label} 300ms driver`,
                        rows.at(-1)?.ms >= 230 && rows.at(-1)?.ms <= 350, rows.at(-1)?.ms);
                    check(`shade: ${name} ${label} fixed top and allocation`, rows.every(row =>
                        Math.abs(row.top - rows[0].top) < 1 && Math.abs(row.allocated - rows[0].allocated) < 1));
                }
                if (name === 'qs') {
                    // A busy renderer may paint no frame near 90 ms. Hold the
                    // same opening geometry before detach with the real pull API.
                    reveal.beginPull();
                    await paintFrame();
                    const progress = Math.min(0.25, 1.5 * reveal._radius / reveal._height);
                    reveal.pull(progress);
                    await paintFrame();
                    check('shade: qs before-detach height is 0.25 d',
                        progress > 0 && Math.abs(reveal.visibleHeight - 0.25 * progress * reveal._height) <= 1,
                    {progress, height: reveal.visibleHeight, full: reveal._height});
                    reveal.release(false, 0);
                    await until('qs geometry pull settles closed', () => !reveal.running);
                }
                await run('reverse', async () => {
                    menu.open();
                    await wait(100);
                    const before = {...reveal.visible};
                    trace.mark('shade.reveal', {shade: name, action: 'reverse-close'});
                    menu.toggle();
                    check(`shade: ${name} reverse keeps current rectangle`,
                        reveal.visible.height === before.height && reveal.visible.width === before.width &&
                        reveal.visible.opacity === before.opacity);
                });
                check(`shade: ${name} reverse ends hidden`, !menu.isOpen && !menu._boxPointer.visible);
                for (const commit of [false, true]) {
                    swipe(pull, fingers, phase.BEGIN);
                    swipe(pull, fingers, phase.UPDATE, 10);
                    await wait(40);
                    // Resolve touchpad distance from visible travel, rather than
                    // assuming the QS's nonlinear reveal matches tray progress.
                    const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
                    let lo = 0, hi = 1;
                    for (let i = 0; i < 24; i++) {
                        const mid = (lo + hi) / 2;
                        if (reveal._geometry(mid, true).height < (commit ? 60 : 52) * scale)
                            lo = mid;
                        else
                            hi = mid;
                    }
                    swipe(pull, fingers, phase.UPDATE, (lo + hi) / 2 * 220);
                    await wait(120);
                    swipe(pull, fingers, phase.END);
                    await until(`${name} ${commit ? '60dp commits' : '52dp returns'}`, () => !reveal.running);
                    check(`shade: ${name} visible-travel threshold ${commit ? 'commits' : 'returns'}`, menu.isOpen === commit);
                    menu.close({animate: false});
                    await wait(40);
                }
                swipe(pull, fingers, phase.BEGIN);
                swipe(pull, fingers, phase.UPDATE, 10);
                await wait(40);
                swipe(pull, fingers, phase.UPDATE, 2);
                swipe(pull, fingers, phase.END);
                await until(`${name} short flick settles`, () => !reveal.running);
                check(`shade: ${name} flick commits below 56dp`, menu.isOpen);
                menu.close({animate: false});
                await wait(40);
                await run('pull', async () => {
                    swipe(pull, fingers, phase.BEGIN);
                    swipe(pull, fingers, phase.UPDATE, 10);
                    for (let i = 0; i < 12; i++) {
                        await wait(16);
                        swipe(pull, fingers, phase.UPDATE, 20);
                    }
                    check(`shade: ${name} overpull resistance`, menu._boxPointer.scale_y > 1 &&
                        menu._boxPointer.scale_y <= 1.12);
                    swipe(pull, fingers, phase.END);
                });
                check(`shade: ${name} pull settles full without effect`, menu.isOpen && reveal.progress === 1 &&
                    !menu.box.get_effect('andromeda-shade-reveal')?.enabled && menu.box.opacity === 255 &&
                    !menu._overlay?.get_effect('andromeda-shade-reveal') &&
                    menu._boxPointer.scale_x === 1 && menu._boxPointer.scale_y === 1 &&
                    Math.abs(reveal.visible.height - menu.box.height) < 1 &&
                    Math.abs(reveal.visible.width - menu.box.width) < 1 &&
                    Math.abs(reveal.visible.radius - 36 * St.ThemeContext.get_for_stage(global.stage).scale_factor) < 0.01);
                const render = reveal._render;
                let idleRenders = 0;
                reveal._render = function () { idleRenders++; return render.call(this); };
                await wait(180);
                reveal._render = render;
                check(`shade: ${name} settled has no reveal paints or clock`, idleRenders === 0 &&
                    !reveal._timeline && !reveal._paintId && !reveal._startId && !reveal._doneId);
                await run('pull-up', async () => {
                    swipe(pull, fingers, phase.BEGIN);
                    for (let i = 0; i < 8; i++) {
                        await wait(16);
                        swipe(pull, fingers, phase.UPDATE, -20);
                    }
                    swipe(pull, fingers, phase.END);
                });
                check(`shade: ${name} pull up closes`, !menu.isOpen);
                menu.open();
                await until(`${name} tween starts before pull takeover`, () => reveal.progress > 0.1);
                const takeover = reveal.progress;
                // The pull claims the reveal on the first update past 8 px, not on BEGIN.
                swipe(pull, fingers, phase.BEGIN);
                swipe(pull, fingers, phase.UPDATE, 10);
                check(`shade: ${name} pull takes current tween progress`, reveal.progress === takeover && !reveal._timeline);
                swipe(pull, fingers, phase.CANCEL);
                await until(`${name} canceled takeover settles`, () => !reveal.running);
                menu.close({animate: false});
                check(`shade: ${name} instant close cleans clip and fades`, !reveal.running &&
                    !menu.box.get_effect('andromeda-shade-reveal')?.enabled && menu.box.opacity === 255 &&
                    !menu._overlay?.get_effect('andromeda-shade-reveal') && !reveal._styled &&
                    !reveal._effect && !reveal._overlayEffect);
                if (name === 'qs') {
                    const page = [...feature._details._pages.values()].find(p =>
                        p.item.constructor.name === 'OutputStreamSlider');
                    if (page) {
                        const owner = {};
                        menu.connectObject('open-state-changed', (_menu, open) => {
                            if (open) {
                                menu.disconnectObject(owner);
                                page.menu.open({animate: false});
                            }
                        }, owner);
                        menu.open();
                        await until('QS opens directly on details', () => !reveal.running);
                        check('shade: QS details page has natural settled layout', page.menu.isOpen &&
                            feature._details._collapsed && !menu._grid.natural_height_set &&
                            !menu._overlay.get_effect('andromeda-shade-reveal'));
                        page.menu.close();
                        await wait(70);
                        await run('close-during-resize', () => menu.close());
                        check('shade: QS close during resize finishes hidden', !menu.isOpen && !page.menu.isOpen);
                    } else {
                        log('shade: QS details SKIP no output stream slider');
                    }
                }
                if (mode === 'shots') {
                    animation.slow_down_factor = 4;
                    await run('film-open', () => menu.open(), true);
                    await run('film-close', () => menu.close(), true);
                    animation.slow_down_factor = 1;
                }
                for (const setting of ['reduced motion', 'animations off', 'power saver']) {
                    if (setting === 'reduced motion') {
                        motionSettings.set_string('reduced-motion', 'reduce');
                        await until('reduced motion observed', () => animation.reducedMotion === St.ReducedMotion.REDUCE);
                    } else if (setting === 'animations off') {
                        animation.inhibit_animations();
                    } else {
                        power.active = true;
                    }
                    try {
                        menu.open();
                        check(`shade: ${name} ${setting} opens instantly`, menu.isOpen && reveal.progress === 1 && !reveal.running);
                        menu.close();
                        check(`shade: ${name} ${setting} closes instantly`, !menu.isOpen && !reveal.running);
                    } finally {
                        if (setting === 'reduced motion') {
                            await motionPreferenceSettled(ext);
                            motionSettings.set_value('reduced-motion', reduced);
                            await until('motion preference restored', () => animation.reducedMotion !== St.ReducedMotion.REDUCE);
                        } else if (setting === 'animations off')
                            animation.uninhibit_animations();
                        else
                            power.active = false;
                    }
                }
            } finally {
                scenario = '';
                global.stage.disconnectObject(owner);
                menu.close({animate: false});
                power.active = powerSaver;
                trace.stop();
            }
        }
        for (const destroyMenu of [false, true]) {
            const menu = new PopupMenu.PopupMenu(Main.panel.statusArea.quickSettings, 0, St.Side.TOP);
            menu.addMenuItem(new PopupMenu.PopupMenuItem('Shade lifecycle fixture'));
            Main.uiGroup.add_child(menu.actor);
            menu.actor.hide();
            const original = menu.open;
            const reveal = new ShadeReveal(menu, () => true, () => {}, () => true);
            reveal.enable();
            const retained = menu.open;
            menu.open();
            await until('lifecycle fixture starts', () => reveal.progress > 0.1);
            if (destroyMenu) {
                menu.destroy();
                check('shade: destroying menu removes clocks and hooks', !reveal._active && !reveal.running &&
                    !reveal._timeline && !reveal._paintId && !reveal._startId);
            } else {
                reveal.destroy();
                check('shade: disable during motion restores stock menu', menu.open === original &&
                    !reveal.running && menu.box.opacity === 255 &&
                    !menu.box.get_effect('andromeda-shade-reveal')?.enabled);
                menu.close({animate: false});
                retained.call(menu, {animate: false});
                check('shade: retained override falls back after disable', menu.isOpen);
                // Let the open's queued layout run first: stock lays out a BoxPointer
                // destroyed on the stack that opened it and logs disposed-object CRITICALs.
                menu.close({animate: false});
                await wait(50);
                menu.destroy();
            }
        }
    } finally {
        animation.slow_down_factor = factor;
        await motionPreferenceSettled(ext);
        motionSettings.set_value('reduced-motion', reduced);
    }
    await wait(80);
    const errors = shellErrorsSince(logStart, /JS ERROR|CRITICAL|(?:shader|GLSL).*(?:warn|fail|error)/i).concat(stageViewWarningsSince(logStart));
    // The retained-override fixture opens and destroys its menu on one stack. Stock
    // does that too with the reveal bypassed: the disposed BoxPointer is still
    // laid out once (theme node, this.bin, spurious allocate). Its node may carry
    // a pseudo-class such as :last-child.
    check('shade: no shader, allocation or runtime errors', errors.filter(line => !/popup-menu-boxpointer popup-menu[\]:]/.test(line) && !/BoxPointer \(0x|this.bin is undefined|Spurious/.test(line)).length === 0, {errors});
}

async function qsDetailsMemory(ext, check) {
    const requested = Number(GLib.getenv('PROBE_SCALE') || 1);
    const restoreScale = requested !== 1 ? await probeScale(check, requested) : null;
    const qs = Main.panel.statusArea.quickSettings.menu;
    const details = ext.stateObj._features.get('quick-settings')._details;
    const {menu} = qs._grid.get_children().find(actor => actor.constructor.name === 'BackgroundAppsToggle');
    try {
        if (requested !== 1 && !(restoreScale && Math.abs(restoreScale.scale - requested) < 0.01)) {
            log(`qsDetailsMemory: SKIP scale ${requested} is not available`);
            return;
        }
        await motionPreferenceSettled(ext);
        let overlays = 0;
        const result = await graphicsMemoryGrowth('qsDetailsMemory', 20, async () => {
            qs.open();
            await wait(500);
            menu.open();
            await wait(500);
            if (details._active?.menu !== menu)
                throw new Error('qsDetailsMemory: the details page did not open');
            // The page stays open, so the closing reveal paints it through the overlay's clip.
            qs.close();
            let overlay = false;
            if (!await poll(() => {
                overlay ||= !!qs._overlay.get_effect('andromeda-shade-reveal')?.get_target_size()[0];
                return !qs.actor.mapped;
            }, 4000))
                throw new Error('qsDetailsMemory: Quick Settings did not close');
            overlays += overlay;
            await wait(100);
        }, () => { overlays = 0; });
        if (!result)
            return;
        check('qsDetailsMemory: every close painted the page through the overlay clip', overlays === 20, {overlays});
        check('qsDetailsMemory: graphics memory grew by less than 100 MB', result.grown < 100_000_000, result, true);
    } finally {
        qs.close({animate: false});
        await restoreScale?.();
    }
}

async function qsPowerMenuWidth(ext, check) {
    await probeDesktop(ext, check, 'qs power menu');
    const qs = Main.panel.statusArea.quickSettings.menu;
    const power = (await featureReady(ext, 'quick-settings'))?._powerMenu;
    check('qs power menu: available', !!power);
    if (!power)
        return;

    const requested = Number(GLib.getenv('PROBE_SCALE') || 1);
    const restoreScale = requested !== 1 ? await probeScale(check) : null;
    try {
        if (requested !== 1)
            check('qs power menu: requested monitor scale', Math.abs(restoreScale?.scale - requested) < 0.01);
        qs.open({animate: false});
        await paintFrame();
        power.open({animate: false});
        await paintFrame();
        const allocated = await poll(() => power.box.mapped && power.box.has_allocation());
        check('qs power menu: allocated', allocated);
        if (!allocated)
            return;

        const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        if (iface.get_double('text-scaling-factor') === 1) {
            const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
            const width = power.box.allocation.get_width() / scale;
            check('qs power menu: outer width at text scale 1', Math.abs(width - 172) < 0.5, {width});
        }
        const labels = power._getMenuItems().filter(item => item.visible).map(item => item.label);
        const clipped = labels.filter(label => !label.mapped || !label.has_allocation() ||
            label.get_preferred_width(-1)[1] > label.allocation.get_width());
        check('qs power menu: row labels fit', labels.length > 0 && clipped.length === 0,
            {clipped: clipped.map(label => label.text)});
    } finally {
        power.close({animate: false});
        qs.close({animate: false});
        await poll(() => !power.actor.mapped && !qs.actor.mapped);
        await restoreScale?.();
    }
}

async function qsLabelMarquee(ext, check) {
    const qs = Main.panel.statusArea.quickSettings.menu;
    const feature = ext.stateObj._features.get('quick-settings');
    const settings = ext.stateObj.getSettings();
    const savedLayout = settings.get_string('qs-tiles');
    const wasEnabled = settings.get_boolean('quick-settings-enabled');
    const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    let restoreScale = null;
    if (Number(GLib.getenv('PROBE_SCALE') || 1) !== 1) {
        restoreScale = await probeScale(check);
        // Let the scale change's dynamic color apply and greeter export finish before measuring.
        await ext.stateObj._features.get('dynamic-color')?.whenIdle();
        await paintFrame();
    }
    const tile = new QuickMenuToggle({title: 'Wi', subtitle: 'A longer subtitle for this wide tile',
        icon_name: 'network-wireless-symbolic'});
    tile.menu.addMenuItem(new PopupMenu.PopupMenuItem('Probe detail'));
    const {_title: title, _subtitle: subtitle} = tile._box.get_first_child();
    const placement = [title, subtitle].map(label => {
        const parent = label.get_parent();
        const {ellipsize, line_wrap, single_line_mode} = label.clutter_text;
        return {label, parent, index: parent.get_children().indexOf(label), ellipsize, line_wrap, single_line_mode};
    });
    let mappedAt = 0, movedAt = 0;
    try {
        qs.close({animate: false});
        await poll(() => !qs.actor.mapped);
        await motionPreferenceSettled(ext);
        qs.addItem(tile, 2);
        if (tile.get_text_direction() === Clutter.TextDirection.RTL) {
            tile.title = 'הגדרות רשת אלחוטית והתקנים מחוברים למחשב';
            tile.subtitle = null;
            qs.open({animate: false});
            check('qs: long RTL tile title ellipsizes at the reading end', await poll(() =>
                feature._tiles.has(tile) && title.mapped && title.clutter_text.ellipsize === Pango.EllipsizeMode.END &&
                title.clutter_text.get_layout().is_ellipsized()));
            if (mode === 'shots')
                await shot('qs-label-rtl', tile);
            return;
        }
        const wrapped = await poll(() => subtitle.get_parent().label === subtitle &&
            feature._details._pages.has(tile), 2000);
        check('qs marquee: closed popup wraps the tile and prepares its details page', wrapped);
        if (!wrapped)
            return;
        const subtitleClip = subtitle.get_parent();
        const titleClip = title.get_parent();
        let scrollingLabel = subtitle;
        if (iface.get_double('text-scaling-factor') > 1) {
            qs.open({animate: false});
            await paintFrame();
            // Let the subtitle fit idle see the label allocations before arming the timing checks.
            await new Promise(resolve => GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                resolve();
                return GLib.SOURCE_REMOVE;
            }));
            if (!subtitle.visible) {
                tile.title = 'Wireless network settings';
                scrollingLabel = title;
            }
            qs.close({animate: false});
            await poll(() => !qs.actor.mapped);
        }
        const clip = scrollingLabel.get_parent();
        clip.connect('notify::mapped', () => {
            if (clip.mapped) {
                mappedAt = GLib.get_monotonic_time();
                movedAt = 0;
            }
        });
        scrollingLabel.connect('notify::translation-x', () => {
            if (scrollingLabel.translation_x !== 0 && !movedAt)
                movedAt = GLib.get_monotonic_time();
        });
        qs.open({animate: false});
        const fades = await poll(() => feature._tiles.has(tile) && clip.mapped && clip._fade?.enabled) &&
            scrollingLabel.clutter_text.ellipsize === Pango.EllipsizeMode.NONE && !scrollingLabel.clutter_text.line_wrap;
        if (scrollingLabel === title) {
            check('qs marquee: long title fades and oversized subtitle stays hidden',
                fades && !subtitle.visible && !subtitleClip.mapped);
        } else {
            check('qs marquee: long subtitle fades and short title fits',
                fades && titleClip.mapped && titleClip._fade?.enabled === false && title.translation_x === 0);
        }
        const animation = St.Settings.get();
        if (animation.enable_animations && animation.reducedMotion !== St.ReducedMotion.REDUCE) {
            const moved = () => scrollingLabel.translation_x !== 0;
            check('qs marquee: first movement begins after two seconds',
                await poll(moved, 4000, 20) && movedAt - mappedAt >= 2000000);
            const duration = clip._timeline?.duration ?? 0;
            check('qs marquee: one pass returns to the original text', duration > 0 &&
                await poll(() => !clip._timeline && scrollingLabel.translation_x === 0, duration + 1500, 20) &&
                !clip._delayId && clip._fade.enabled);
            const shade = ext.stateObj._features.get('panel-menu-reveal');
            if (shade && !shade._power.active) {
                const {pullReveal} = await import(`file://${ext.path}/lib/shadeReveal.js`);
                const reveal = pullReveal(qs);
                const openedAt = mappedAt;
                movedAt = 0;
                const pulling = reveal?.beginPull() && reveal.pull(0.65);
                check('qs marquee: closing pull holds the open shade', pulling && reveal.pulling && qs.isOpen);
                if (pulling) {
                    await paintFrame();
                    reveal.release(true, 0);
                    const snappedBack = await poll(() => !reveal.running, 4000, 20);
                    await paintFrame();
                    check('qs marquee: snapping back keeps the completed pass at rest',
                        snappedBack && qs.isOpen && clip.mapped && mappedAt === openedAt && !movedAt &&
                        !clip._delayId && !clip._timeline && scrollingLabel.translation_x === 0);
                }
            }
            qs.close({animate: false});
            await poll(() => !clip.mapped);
            qs.open({animate: false});
            check('qs marquee: reopening starts a new pass', await poll(moved, 4000, 20));
            qs.close({animate: false});
            check('qs marquee: close cancels and resets the in-flight pass',
                await poll(() => !clip.mapped && !clip._timeline && !clip._delayId && scrollingLabel.translation_x === 0));

            // Open a detail from the outer menu's first open signal, as the media chip does.
            const openId = qs.connect('open-state-changed', (_qs, open) => {
                if (open)
                    tile.menu.open();
            });
            try {
                qs.open();
            } finally {
                qs.disconnect(openId);
            }
            check('qs marquee: details open with the grid still mapped',
                await poll(() => tile.menu.isOpen && feature._details._collapsed &&
                    qs._grid.opacity === 0 && clip.mapped, 2000, 20));
            await wait(2200);
            check('qs marquee: hidden grid neither waits nor scrolls',
                !movedAt && !clip._delayId && !clip._timeline && scrollingLabel.translation_x === 0);
            let shownAt = 0;
            const opacityId = qs._grid.connect('notify::opacity', () => {
                if (qs._grid.opacity === 255 && !shownAt)
                    shownAt = GLib.get_monotonic_time();
            });
            try {
                tile.menu.box.get_first_child().get_first_child().emit('clicked', 1);
                check('qs marquee: Back starts a fresh two-second wait when the grid is shown',
                    await poll(moved, 5000, 20) && shownAt > 0 && movedAt - shownAt >= 2000000);
            } finally {
                qs._grid.disconnect(opacityId);
            }
        } else {
            await wait(2200);
            check('qs marquee: reduced motion or disabled animations retain the fade',
                clip._fade.enabled && scrollingLabel.translation_x === 0 && !clip._timeline && !clip._delayId);
        }
        qs.close({animate: false});
        await poll(() => !qs.actor.mapped);
        settings.set_boolean('quick-settings-enabled', false);
        check('qs marquee: disable restores stock label positions and text layout', placement.every(saved => {
            const {label, parent, index, ellipsize, line_wrap, single_line_mode} = saved;
            const text = label.clutter_text;
            return label.get_parent() === parent && parent.get_child_at_index(index) === label &&
                text.ellipsize === ellipsize && text.line_wrap === line_wrap &&
                text.single_line_mode === single_line_mode && label.translation_x === 0;
        }));
    } finally {
        qs.close({animate: false});
        await poll(() => !qs.actor.mapped);
        tile.menu.destroy();
        tile.destroy();
        settings.set_string('qs-tiles', savedLayout);
        if (wasEnabled && !settings.get_boolean('quick-settings-enabled')) {
            settings.set_boolean('quick-settings-enabled', true);
            await featureReady(ext, 'quick-settings');
        }
        await restoreScale?.();
    }
}

async function qsEditDragOut(editor, qs, settings, check, scale, keyboard) {
    editor._flush();
    const saved = settings.get_string('qs-tiles');
    const customized = editor._customized;
    const layout = {...editor._layout, known: editor._layout.known.slice()};
    const history = editor._history.slice();
    // Keep the first catalogue section in view with Current tiles at every scale.
    const firstTwo = () => editor._layout.order.filter(({id}) => editor._previews.has(id)).slice(0, 2);
    const pair = firstTwo()
        .map(({id}) => ({id, size: 'wide'}));
    check('qs-edit drag: two current tiles available', pair.length === 2);
    if (pair.length !== 2)
        return;
    const [first, second] = pair.map(({id}) => id);
    const shown = editor._layout.order.filter(({id}) => editor._previews.has(id));
    const preview = id => editor._previews.get(id);
    const title = preview(first)._button.accessible_name;
    const pointer = qsPointerDevice();
    const center = actor => {
        const {x, y, width, height} = allocatedBounds(actor);
        return [Math.round(x + width / 2), Math.round(y + height / 2)];
    };
    const move = async (x, y, delay = 35) => {
        pointer.notify_absolute_motion(GLib.get_monotonic_time(), x, y);
        await wait(delay);
        await paintFrame();
    };
    const button = state => pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, state);
    let pressed = false;
    const external = [];
    const begin = async (actor, resize = false, id = first) => {
        // Let Mutter update the pointer sprite, then aim again using the latest allocation.
        await move(...center(actor), 150);
        const targetCenter = center(actor);
        await move(...targetCenter, 150);
        const target = {mapped: actor.mapped, reactive: actor.reactive};
        button(Clutter.ButtonState.PRESSED);
        pressed = true;
        const received = await poll(() => editor._drag?.id === id && editor._drag.resize === resize);
        let detail;
        if (!received) {
            const position = global.get_pointer().slice(0, 2);
            const picked = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, ...position);
            const drag = editor._drag;
            detail = {
                pointer: position,
                targetCenter,
                picked: picked ? {type: picked.constructor.name, accessible_name: picked.accessible_name ?? null,
                    reactive: picked.reactive, mapped: picked.mapped} : null,
                drag: drag ? {id: drag.id, resize: drag.resize} : null,
                target,
            };
        }
        check('qs-edit drag: tile press received', received, detail);
        return received;
    };
    const release = async () => {
        button(Clutter.ButtonState.RELEASED);
        pressed = false;
        check('qs-edit drag: release received', await poll(() => !editor._drag));
        await paintFrame();
    };
    const availablePoint = () => center(editor._available.get_first_child().get_first_child());
    const pastPanelEdge = () => {
        const {x, right} = allocatedBounds(qs._boxPointer);
        const monitor = Main.layoutManager.findMonitorForActor(editor._page);
        const gap = 24 * scale;
        return [Math.round(x - gap >= monitor.x ? x - gap : right + gap), center(preview(first)._button)[1]];
    };
    const hint = () => editor._removeButton.has_style_pseudo_class('hover');
    const opacity = value => poll(() => editor._drag?.ghost?.opacity === value);
    const ids = () => editor._layout.order.map(({id}) => id).join(',');
    const settleTiles = async (tiles = [first, second]) => {
        await paintFrame();
        check('qs-edit drag: tile placement settles', await poll(() =>
            !editor._crossfading && !editor._placementLater && tiles.every(id =>
                !preview(id)?.get_transition('translation-x') && !preview(id)?.get_transition('translation-y')), 5000, 20));
    };
    try {
        editor._change(() => (editor._layout.order = pair));
        const startHistory = editor._history.length;
        editor._scroll.vadjustment.value = editor._scroll.vadjustment.lower;
        await settleTiles();
        await begin(preview(first)._button);
        await move(...center(preview(second)._button));
        check('qs-edit drag: ghost opacity 220 inside and tile reordered', await opacity(220) &&
            ids() === [second, first].join(','));
        await move(...availablePoint());
        check('qs-edit drag: catalogue hover fades ghost to 128 and preserves its slot', await opacity(128) &&
            hint() && editor._removeButton.reactive && ids() === [second, first].join(','));
        await release();
        const catalog = editor._available.get_children().flatMap(section => section.get_children()[1].get_children())
            .find(actor => actor.accessible_name === `Add ${title}`);
        check('qs-edit drag: catalogue drop removes tile and makes it addable', !preview(first) &&
            catalog?.reactive && catalog.child.get_first_child().get_children()
                .some(actor => actor.icon_name === 'list-add-symbolic' && actor.visible) &&
            !hint() && global.stage.get_key_focus() === preview(second)._button &&
            editor._history.length === startHistory + 1);
        editor.undo();
        check('qs-edit drag: one undo restores the original slot', ids() === [first, second].join(',') &&
            editor._history.length === startHistory);
        await settleTiles();

        await begin(preview(first)._button);
        await move(...availablePoint());
        check('qs-edit drag: ghost fades to 128 outside', await opacity(128) && hint());
        await move(...center(preview(second)._button));
        check('qs-edit drag: re-entry restores opacity 220 and clears the hint', await opacity(220) && !hint());
        await wait(350);
        check('qs-edit drag: holding a reorder saves the last completed order', editor._drag &&
            JSON.parse(settings.get_string('qs-tiles') || '{}')?.order?.map(({id}) => id).join(',') === [first, second].join(','));
        await release();
        check('qs-edit drag: re-entry drop keeps the reordered tile', ids() === [second, first].join(','));
        editor.undo();
        await settleTiles();

        await begin(preview(first)._button);
        await move(...pastPanelEdge());
        await release();
        check('qs-edit drag: drop past the panel edge removes the tile', qs.isOpen && editor.editing && !preview(first));
        editor.undo();
        await settleTiles();

        await begin(preview(first)._button);
        await release();
        await begin(preview(first)._handle, true);
        await move(...pastPanelEdge());
        await release();
        check('qs-edit drag: resize released outside changes size only', ids() === [first, second].join(',') &&
            editor._layout.order[0].size === 'small' && editor._history.length === startHistory + 1 && !hint());

        // Small tile over a wide one: a still or shaking pointer must not swap them back and forth.
        await settleTiles();
        await begin(preview(first)._button);
        const wideBounds = allocatedBounds(preview(second));
        const hover = async fraction => {
            const orders = [];
            const across = editor._current.text_direction === Clutter.TextDirection.RTL ? 1 - fraction : fraction;
            for (let shake = 0; shake < 6; shake++) {
                await move(Math.round(wideBounds.x + wideBounds.width * across) + shake % 2, center(preview(second)._button)[1]);
                orders.push(ids());
            }
            return [...new Set(orders)].join(' | ');
        };
        const early = await hover(0.3);
        const late = await hover(0.8);
        check('qs-edit drag: a small tile passes a wide one once, past its middle, without flipping',
            early === [first, second].join(',') && late === [second, first].join(','), {early, late});
        await release();
        editor.undo();
        await settleTiles();

        // Dropping the small tile on the last row repacks three rows into two, away from the pointer.
        const five = shown.slice(0, 5)
            .map(({id}, index) => ({id, size: index % 2 ? 'small' : 'wide'}));
        if (five.length < 5) {
            log('qs-edit drag: SKIP fewer than five tiles for the row repack');
        } else {
            const beforeFive = editor._layout.order;
            editor._layout.order = five;
            editor._markPageDirty();
            editor._apply();
            await settleTiles(five.map(({id}) => id));
            const held = five[1].id;
            const rows = () => new Set([...editor._previews.values()].map(actor => actor._qsEditCell[0])).size;
            const fullHeight = editor._current.height;
            const startRows = rows();
            await begin(preview(held)._button, false, held);
            const lastBounds = allocatedBounds(preview(five[4].id));
            const farHalf = editor._current.text_direction === Clutter.TextDirection.RTL ? 0.2 : 0.8;
            const spot = [Math.round(lastBounds.x + lastBounds.width * farHalf), center(preview(five[4].id)._button)[1]];
            await move(...spot);
            await move(spot[0] + 1, spot[1], 400);
            check('qs-edit drag: a reorder that saves a row keeps the container height', startRows === 3 && rows() === 2 &&
                editor._current.height === fullHeight && !editor._drag?.outside,
            {startRows, rows: rows(), height: editor._current.height, fullHeight});
            await release();
            check('qs-edit drag: the drop on the saved row keeps the tile', !!preview(held) && ids().split(',').length === 5);
            check('qs-edit drag: the container shrinks after the drop',
                await poll(() => editor._current.height < fullHeight));
            editor.undo();
            editor._layout.order = beforeFive;
            editor._markPageDirty();
            editor._apply();
            await settleTiles();
        }

        editor._flush();
        settings.set_string('qs-tiles', '');
        await paintFrame();
        const stockOrder = editor._layout.order.map(({id}) => id);
        const stockIndex = stockOrder.findIndex((id, index) => preview(id) && preview(stockOrder[index + 1]));
        const [stockFirst, stockSecond] = stockIndex < 0 ? [] : stockOrder.slice(stockIndex, stockIndex + 2);
        check('qs-edit drag: stock layout is active before the first drag', !editor._customized && !!stockSecond);
        if (!stockSecond)
            return;
        editor._scroll.vadjustment.value = editor._scroll.vadjustment.lower;
        await settleTiles([stockFirst, stockSecond]);
        if (!await begin(preview(stockFirst)._button, false, stockFirst))
            return;
        const originalSlot = center(preview(stockFirst)._button);
        await move(...center(preview(stockSecond)._button));
        check('qs-edit drag: the first drag provisionally reorders the stock tiles', await opacity(220) &&
            editor._layout.order.findIndex(({id}) => id === stockSecond) <
                editor._layout.order.findIndex(({id}) => id === stockFirst));
        const DragProbeToggle = GObject.registerClass(class AndromedaQSEditDragProbeToggle extends QuickToggle {});
        const sibling = [...editor._records.values()].find(record => record.id === stockSecond).actor;
        const addExternal = title => {
            const tile = new DragProbeToggle({title, icon_name: 'starred-symbolic'});
            external.push(tile);
            qs.insertItemBefore(tile, sibling, 2);
            return [tile, editor._records.get(tile)?.id];
        };
        const [stockTile, externalId] = addExternal('Discovered while dragging');
        check('qs-edit drag: a tile discovered while held joins Current tiles',
            await poll(() => !!preview(externalId)) && !!editor._drag);
        await wait(350);
        check('qs-edit drag: holding the first drag leaves the saved stock layout untouched',
            !!editor._drag && !editor._customized && settings.get_string('qs-tiles') === '');
        await settleTiles([stockFirst, stockSecond, externalId]);
        await move(...originalSlot);
        await release();
        await wait(350);
        const defaultWithExternal = editor._layout.order.map(({id}) => id);
        const externalIndex = defaultWithExternal.indexOf(externalId);
        check('qs-edit drag: returning to the original slot leaves the reconciled stock layout unsaved',
            defaultWithExternal.filter(id => id !== externalId).join(',') === stockOrder.join(',') &&
            externalIndex > defaultWithExternal.indexOf('screenshot') &&
            externalIndex < defaultWithExternal.indexOf('background-apps') && stockTile.visible && !editor._customized &&
            !editor._history.length && settings.get_string('qs-tiles') === '');

        editor.resize(stockFirst);
        await settleTiles([stockFirst, stockSecond, externalId]);
        if (!await begin(preview(stockFirst)._button, false, stockFirst))
            return;
        await move(...center(preview(stockSecond)._button));
        const [newTile, newId] = addExternal('Discovered after resizing');
        // Active apps and Quick note still end the layout, so the new tile goes before them.
        const customizedOrder = defaultWithExternal.flatMap(id => id === 'background-apps' ? [newId, id] : [id]).join(',');
        check('qs-edit drag: the customized layout discovers the new tile while held',
            await poll(() => !!preview(newId)) && !!editor._drag);
        tapKey(keyboard, Clutter.KEY_Escape);
        check('qs-edit drag: Escape restores the pre-drag order and keeps the discovered tile',
            await poll(() => !editor._drag) && qs.isOpen && editor.editing &&
            ids() === customizedOrder && preview(newId) && newTile.visible);
        await release();
        editor.undo();
        editor._flush();
        const undone = JSON.parse(settings.get_string('qs-tiles') || '{}');
        check('qs-edit drag: Undo saves the newly discovered tile and restores the old size',
            undone.order?.map(({id}) => id).join(',') === customizedOrder &&
            undone.order.find(({id}) => id === stockFirst)?.size === 'wide' &&
            undone.known.includes(newId) && newTile.visible && !!preview(newId));
    } finally {
        if (pressed) {
            editor._cancelDrag();
            button(Clutter.ButtonState.RELEASED);
            await wait(35);
        }
        for (const tile of external)
            tile.destroy();
        editor._cancelWrite();
        settings.set_string('qs-tiles', saved);
        await paintFrame();
        editor._customized = customized;
        editor._layout = layout;
        editor._history = history;
        editor._apply();
    }
}

async function qsEditDragOwnership(editor, qs, settings, check, keyboard) {
    editor._flush();
    const saved = settings.get_string('qs-tiles');
    const pointer = qsPointerDevice();
    const shade = editor._owner._shadeReveal;
    const order = () => JSON.stringify(editor._layout.order);
    const visible = () => editor._layout.order.map(({id}) => id).filter(id => editor._previews.has(id));
    const previewButton = id => editor._previews.get(id)._button;
    const grabbed = () => global.stage.get_grab_actor() === qs.actor;
    const closed = () => !qs.isOpen && !qs.actor.mapped;
    const focus = () => global.stage.get_key_focus();
    const center = actor => {
        const {x, y, width, height} = allocatedBounds(actor);
        return [Math.round(x + width / 2), Math.round(y + height / 2)];
    };
    const move = point => pointer.notify_absolute_motion(GLib.get_monotonic_time(), ...point);
    const held = new Set();
    let touchHeld = false;
    const button = (down, number = Clutter.BUTTON_PRIMARY) => {
        pointer.notify_button(GLib.get_monotonic_time(), number,
            down ? Clutter.ButtonState.PRESSED : Clutter.ButtonState.RELEASED);
        if (down)
            held.add(number);
        else
            held.delete(number);
    };
    const enter = async () => {
        qs.open();
        await poll(() => qs.isOpen && !shade.running, 5000);
        editor.enter();
        return await poll(() => editor.editing && editor._page?.mapped && !editor._crossfading && grabbed(), 5000);
    };
    const aim = async id => {
        move(center(previewButton(id)));
        await wait(150);
        move(center(previewButton(id)));
        await paintFrame();
    };
    const start = async (from, to, touchscreen = null) => {
        const initial = order();
        const adjustment = editor._scroll.vadjustment;
        adjustment.value = adjustment.lower;
        await paintFrame();
        const top = editor._previews.get(from)._qsEditBounds[0] + editor._current.allocation.y1;
        adjustment.value = Math.max(adjustment.lower, Math.min(top, adjustment.upper - adjustment.page_size));
        await paintFrame();
        check('qs-edit ownership: preview positions settle', await poll(() => !editor._placementLater &&
            [from, to].every(id => {
                const preview = editor._previews.get(id);
                return !preview.get_transition('translation-x') && !preview.get_transition('translation-y');
            }), 5000));
        if (!touchscreen)
            await aim(from);
        const origin = center(previewButton(from));
        if (touchscreen) {
            touchscreen.notify_touch_down(GLib.get_monotonic_time(), 0, ...origin);
            touchHeld = true;
        } else {
            button(true);
        }
        if (!await poll(() => editor._drag?.id === from && !editor._drag.resize))
            throw new Error(`qs-edit: preview press did not start dragging ${from}`);
        const target = center(previewButton(to));
        if (touchscreen)
            touchscreen.notify_touch_motion(GLib.get_monotonic_time(), 0, ...target);
        else
            move(target);
        if (!await poll(() => editor._drag?.ghost && order() !== initial))
            throw new Error(`qs-edit: drag from ${from} to ${to} did not reorder`);
        return {origin, ghost: editor._drag.ghost};
    };
    const sendDuringClose = async (type, send, target = null) => {
        let delivered = false;
        let duringClose = false;
        const id = qs.actor.connect('captured-event', (_actor, event) => {
            if (event.type() === type && event.get_button() === Clutter.BUTTON_PRIMARY) {
                delivered = true;
                const actor = global.stage.get_event_actor(event);
                duringClose = qs.isOpen && grabbed() && shade.closing &&
                    (!target || actor === target || !!actor && target.contains(actor));
            }
            return Clutter.EVENT_PROPAGATE;
        });
        try {
            send();
            return await poll(() => delivered, 500) && duringClose;
        } finally {
            qs.actor.disconnect(id);
        }
    };
    const startClose = () => {
        const drag = editor._drag;
        qs.close();
        return qs.isOpen && grabbed() && shade.closing && !!drag && drag.abandoned;
    };
    const ghostGone = ghost => !Main.uiGroup.get_children().includes(ghost);
    try {
        settings.set_string('qs-tiles', '');
        const entered = await enter();
        const [first, second] = visible();
        check('qs-edit ownership: stock editor has two visible previews', entered && !editor._customized && !!second);
        if (!entered || editor._customized || !second)
            return;
        const stock = order();
        const unchanged = () => settings.get_string('qs-tiles') === '' && !editor._customized && order() === stock;

        const firstDrag = await start(first, second);
        check('qs-edit P1: close keeps the popup and grab while abandoning the drag', startClose());
        await wait(100);
        check('qs-edit P1: release reaches the popup mid-close',
            await sendDuringClose(Clutter.EventType.BUTTON_RELEASE, () => button(false)));
        check('qs-edit P1: close finishes and releases the grab', await poll(closed, 5000) && !grabbed());
        await wait(350);
        check('qs-edit P1: the layout stays unsaved and the ghost is removed',
            unchanged() && !editor._drag && ghostGone(firstDrag.ghost));

        check('qs-edit P2: reopen and enter edit mode', await enter());
        const secondDrag = await start(first, second);
        editor._resetButton.grab_key_focus();
        check('qs-edit P2: begin closing with the primary button held', startClose());
        await wait(100);
        check('qs-edit P2: the shade is still closing before reversal', qs.isOpen && grabbed() && shade.closing);
        qs.open();
        const reversed = await poll(() => !shade.running && !editor._drag, 5000);
        check('qs-edit P2: reversal rolls back while the button is held and keeps Escape active',
            reversed && qs.isOpen && grabbed() && editor.editing && !!editor._escapeFilter &&
            unchanged() && ghostGone(secondDrag.ghost));
        button(false);
        const restoredFocus = focus() === editor._resetButton;
        tapKey(keyboard, Clutter.KEY_Tab);
        check('qs-edit P2: focus is restored and Tab wraps to Back',
            restoredFocus && await poll(() => focus() === editor._back));
        tapKey(keyboard, Clutter.KEY_Escape);
        check('qs-edit P2: Escape exits edit mode and keeps Quick Settings open',
            await poll(() => !editor.editing && !editor._page?.visible, 5000) && qs.isOpen);

        check('qs-edit P3: edit mode is open before closing', await enter());
        await aim(first);
        const target = previewButton(first);
        qs.close();
        const pressedDuringClose = await sendDuringClose(Clutter.EventType.BUTTON_PRESS, () => button(true), target);
        check('qs-edit P3: a preview press during the close starts no drag', pressedDuringClose && !editor._drag);
        button(false);
        check('qs-edit P3: close completes with the stock layout', await poll(closed, 5000) && unchanged());

        check('qs-edit P4: reopen and enter edit mode', await enter());
        const fourthDrag = await start(first, second);
        button(true, Clutter.BUTTON_SECONDARY);
        check('qs-edit P4: button 3 rolls back and leaves focus on a mapped actor',
            await poll(() => !editor._drag) && qs.isOpen && editor.editing && !shade.closing &&
            !!focus()?.mapped && ghostGone(fourthDrag.ghost));
        button(false, Clutter.BUTTON_SECONDARY);
        button(false);
        await wait(350);
        check('qs-edit P4: the competing press saves nothing', unchanged());

        const stockIds = editor._layout.order.map(({id}) => id);
        const shown = visible();
        const gap = shown.findIndex((id, index) => index + 1 < shown.length &&
            stockIds.indexOf(shown[index + 1]) - stockIds.indexOf(id) > 1);
        if (gap < 0) {
            log('qs-edit P5: SKIP no preview-less entry between visible stock tiles');
        } else {
            const {origin, ghost} = await start(shown[gap], shown[gap + 1]);
            await paintFrame();
            move(origin);
            check('qs-edit P5: dragging back across the hidden entry restores the stock order', await poll(unchanged));
            button(false);
            check('qs-edit P5: the drop ends the drag', await poll(() => !editor._drag) && ghostGone(ghost));
            await wait(350);
            check('qs-edit P5: returning to the original visible slot saves nothing', unchanged());
        }

        const index = Math.max(0, gap);
        const expected = shown.slice();
        [expected[index], expected[index + 1]] = [expected[index + 1], expected[index]];
        const from = previewButton(shown[index]);
        from.emit('clicked', 1);
        from.grab_key_focus();
        keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Control_L, Clutter.KeyState.PRESSED);
        try {
            tapKey(keyboard, Clutter.KEY_Right);
        } finally {
            keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Control_L, Clutter.KeyState.RELEASED);
        }
        check('qs-edit P6: Ctrl+Right moves exactly one visible slot',
            await poll(() => JSON.stringify(visible()) === JSON.stringify(expected)));

        editor._flush();
        const beforeTouch = settings.get_string('qs-tiles');
        const [touchFrom, touchTo] = visible();
        qsTouchscreen ?? setQsTouchscreen(global.stage.context.get_backend().get_default_seat()
            .create_virtual_device(Clutter.InputDeviceType.TOUCHSCREEN_DEVICE));
        const touchDrag = await start(touchFrom, touchTo, qsTouchscreen);
        const reordered = order();
        await paintFrame();
        qsTouchscreen.notify_touch_up(GLib.get_monotonic_time(), 0);
        touchHeld = false;
        check('qs-edit P7: lifting the finger ends the touch drag and removes the ghost',
            await poll(() => !editor._drag) && ghostGone(touchDrag.ghost));
        check('qs-edit P7: the touch drop saves the reordered tiles', await poll(() => {
            const raw = settings.get_string('qs-tiles');
            return raw !== beforeTouch && JSON.stringify(JSON.parse(raw || '{}').order) === reordered;
        }));
    } finally {
        editor._rollbackDrag();
        if (touchHeld)
            qsTouchscreen.notify_touch_up(GLib.get_monotonic_time(), 0);
        for (const number of held)
            button(false, number);
        editor._cancelWrite();
        settings.set_string('qs-tiles', saved);
        if (!qs.isOpen || shade.closing)
            qs.open();
        editor.leave(false);
        await paintFrame();
    }
}

async function qsEditBackAfterAdd(editor, qs, settings, check) {
    const tileIds = ['dark-mode', 'dnd'];
    const size = id => editor._layout.order.find(entry => entry.id === id)?.size;
    const preview = id => editor._previews.get(id);
    const pointer = qsPointerDevice();
    const move = (x, y) => pointer.notify_absolute_motion(GLib.get_monotonic_time(), Math.round(x), Math.round(y));
    const button = state => pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, state);
    const center = actor => {
        const {x, y, width, height} = allocatedBounds(actor);
        return [x + width / 2, y + height / 2];
    };
    const click = async actor => {
        move(...center(actor));
        await wait(250);
        button(Clutter.ButtonState.PRESSED);
        await wait(80);
        button(Clutter.ButtonState.RELEASED);
    };

    qs.close({animate: false});
    const order = editor._layout.order.filter(({id}) => id !== 'screenshot').map(({id}) => ({id, size: 'wide'}));
    settings.set_string('qs-tiles', JSON.stringify({...editor._layout, order}));
    // The Edit tiles button lives in the closed panel, so it is checked once the panel is open.
    const ready = await poll(() => !qs.actor.mapped &&
        tileIds.every(id => size(id) === 'wide') && !size('screenshot'), 5000);
    check('qs-edit Back: wide resize targets and Screenshot available to add', ready);
    if (!ready)
        return;

    await click(qs.sourceActor);
    const opened = await poll(() => qs.isOpen && !editor._owner._shadeReveal.running && editor._owner._editButton?.mapped, 5000);
    check('qs-edit Back: pointer opens Quick Settings', opened);
    if (!opened)
        return;
    await click(editor._owner._editButton);
    const editing = await poll(() => editor.editing && editor._page?.mapped && !editor._crossfading, 5000);
    check('qs-edit Back: pointer opens Edit tiles', editing);
    if (!editing)
        return;

    const scroll = editor._scroll;
    const adjustment = scroll.vadjustment;
    const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
    const scrollTarget = (actor, preferred) => {
        const {y, bottom} = allocatedBounds(scroll);
        const [, cy] = center(actor);
        const lower = Math.max(adjustment.lower, Math.ceil(adjustment.value + cy - bottom + 4 * scale));
        const upper = Math.min(adjustment.upper - adjustment.page_size,
            Math.floor(adjustment.value + cy - y - 4 * scale));
        return Math.min(upper, Math.max(lower, preferred));
    };
    try {
        for (const id of tileIds) {
            const tile = preview(id);
            check(`qs-edit Back: ${id} preview is available`, !!tile);
            if (!tile)
                return;
            adjustment.value = scrollTarget(tile._button, adjustment.value);
            await paintFrame();
            await click(tile._button);
            const selected = await poll(() => editor._selected === id && tile._handle.mapped && !editor._drag);
            check(`qs-edit Back: pointer selects ${id}`, selected);
            if (!selected)
                return;
            await paintFrame();
            await click(tile._handle);
            const resized = await poll(() => size(id) === 'small' && !editor._drag);
            check(`qs-edit Back: handle click resizes ${id}`, resized);
            if (!resized)
                return;
            await paintFrame();
            await poll(() => !editor._placementLater && [...editor._previews.values()].every(actor =>
                !actor.get_transition('translation-x') && !actor.get_transition('translation-y')), 5000);
        }

        const screenshot = editor._catalogueEntries.get('screenshot');
        check('qs-edit Back: Screenshot has an enabled add badge', screenshot?.badge.mapped && screenshot.button.reactive);
        if (!screenshot?.badge.mapped || !screenshot.button.reactive)
            return;
        if (adjustment.upper <= adjustment.lower + adjustment.page_size) {
            // Give the scroll view a range if the whole catalogue fits.
            scroll.height = Math.round(adjustment.page_size * 0.75);
            await paintFrame();
        }
        const preferred = 300 * scale;
        const [backX, backY] = center(editor._back);
        const approachY = allocatedBounds(scroll).y + 4 * scale;
        // When the badge is reachable at such an offset, leave a tile partly
        // clipped under Back so that approaching from below tests sprite caching.
        const clippedOffsets = [];
        for (const {_button} of editor._previews.values()) {
            const {x, y, right, bottom} = allocatedBounds(_button);
            if (backX < x || backX >= right)
                continue;
            const start = Math.ceil(adjustment.value + y - backY + 1);
            const end = Math.floor(adjustment.value + bottom - approachY - 1);
            const value = scrollTarget(screenshot.badge, Math.max(start, Math.min(end, preferred)));
            if (value >= start && value <= end)
                clippedOffsets.push(value);
        }
        clippedOffsets.sort((a, b) => Math.abs(a - preferred) - Math.abs(b - preferred));
        await adjustment.easeAsync(clippedOffsets[0] ?? scrollTarget(screenshot.badge, preferred),
            {duration: 700, mode: Clutter.AnimationMode.EASE_IN_OUT_QUAD});
        check('qs-edit Back: the catalogue is scrolled before adding', adjustment.value > adjustment.lower);
        await click(screenshot.badge);
        const added = await poll(() => editor._layout.order.at(-1)?.id === 'screenshot' &&
            size('screenshot') === 'small' && global.stage.get_key_focus() === preview('screenshot')?._button, 3000);
        check('qs-edit Back: Screenshot + adds a small tile and focuses its preview', added);
        if (!added)
            return;

        await wait(3000);
        // Approach Back from inside the scroll view, across its top clip.
        move(center(editor._back)[0], allocatedBounds(scroll).y + 4 * scale);
        await wait(35);
        const before = {selected: editor._selected, drag: editor._drag?.id, scroll: adjustment.value};
        await click(editor._back);
        const left = await poll(() => !editor.editing, 2000);
        check('qs-edit: first Back pointer click leaves after two resizes and an add', left && qs.isOpen,
            {before, selectedAfter: editor._selected, popupOpen: qs.isOpen});
    } finally {
        scroll.height = -1;
    }
}

async function qsEdit(ext, check) {
    if (Main.sessionMode.currentMode !== 'user')
        return;
    const desktopSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const savedAnimations = desktopSettings.get_value('enable-animations');
    const textScale = desktopSettings.get_double('text-scaling-factor');
    check('qs-edit: requested text scale is active', textScale === Number(GLib.getenv('PROBE_TEXT_SCALE') || 1));
    const settings = ext.stateObj.getSettings();
    const saved = settings.get_string('qs-tiles');
    const qs = Main.panel.statusArea.quickSettings.menu;
    const savedPointer = global.get_pointer().slice(0, 2);
    let feature = ext.stateObj._features.get('quick-settings');
    let editor = feature._edit;
    const grid = qs._grid;
    const focus = () => global.stage.get_key_focus();
    const keyboard = bouncerKeyboardDevice();
    const focusTile = () => [...editor._records.values()].find(({id, actor}) =>
        id && actor.visible && actor.get_parent() === grid && focus() && actor.contains(focus()))?.actor;
    const slot = editor._slot;
    await wait(350);
    const first = slot.get_first_child();
    const last = slot.get_last_child();
    const slotPseudo = slot.get_style_pseudo_class();
    const hasEnds = actor => /(?:^|\s)(?:first|last)-child(?:\s|$)/.test(actor.get_style_pseudo_class() ?? '');
    const checkSlot = phase => {
        const page = editor._pageMounted ? editor._page : null;
        check(`qs-edit: slot ${phase}`, editor._slot === slot && slot.get_parent() === qs.box &&
            grid.get_parent() === slot && !hasEnds(grid) && slot.get_style_pseudo_class() === slotPseudo &&
            slot.get_first_child() === first && slot.get_last_child() === last && first.visible && last.visible &&
            slot.get_child_at_index(1) === grid && slot.get_n_children() === (page ? 4 : 3) &&
            (!page || slot.get_child_at_index(2) === page && !hasEnds(page)));
    };
    const checkBuildRow = phase => {
        const row = feature._buildRow;
        if (!/^nightly-\d{8}(?:-\d+)?$/.test(ext.metadata['version-name'])) {
            check(`qs-edit: only a nightly has a build row ${phase}`, !row);
            return;
        }
        const children = row instanceof St.BoxLayout && row.get_parent() === grid ? row.get_children() : [];
        const [icon, label] = children;
        const present = children.length === 2 && icon instanceof St.Icon && icon.visible &&
            label instanceof St.Label && label.visible && label.text.startsWith('Andromeda ');
        check(`qs-edit: build row has an icon and names Andromeda ${phase}`, present);
        if (!present)
            return;
        const visible = grid.get_children().filter(child => child.visible);
        const layout = grid.layout_manager;
        check(`qs-edit: build row is the last visible child and spans the grid ${phase}`,
            visible.at(-1) === row && layout._getColSpan(grid, row) === layout.nColumns);
        const {x1, y1, x2, y2} = row.allocation;
        const {allocation} = grid;
        const tiles = visible.filter(child => child !== row && child !== layout._overlay);
        check(`qs-edit: build row is within the grid below every tile ${phase}`,
            x1 >= 0 && y1 >= 0 && x2 > x1 && y2 > y1 &&
            x2 <= allocation.get_width() && y2 <= allocation.get_height() &&
            tiles.every(child => {
                const bottom = child.allocation.y2;
                return Number.isFinite(bottom) && bottom <= y1;
            }));
        const iconBox = icon.allocation;
        const labelBox = label.allocation;
        const iconMiddle = (iconBox.y1 + iconBox.y2) / 2;
        const labelMiddle = (labelBox.y1 + labelBox.y2) / 2;
        check(`qs-edit: build icon and label have matching vertical middles ${phase}`,
            Math.abs(iconMiddle - labelMiddle) <= 1, {iconMiddle, labelMiddle});
        const pairMiddle = x1 + (Math.min(iconBox.x1, labelBox.x1) + Math.max(iconBox.x2, labelBox.x2)) / 2;
        const gridMiddle = allocation.get_width() / 2;
        check(`qs-edit: build icon and label are centered together in the grid ${phase}`,
            Math.abs(pairMiddle - gridMiddle) <= 1, {pairMiddle, gridMiddle});
        const tilesBottom = Math.max(...tiles.map(child => child.allocation.y2));
        const panelBottom = qs.box.get_transformed_extents().get_bottom_right().y;
        const gridTop = grid.get_transformed_position()[1];
        const gapAbove = y1 + labelBox.y1 - tilesBottom;
        const gapBelow = panelBottom - (gridTop + y1 + labelBox.y2);
        check(`qs-edit: build label is midway between the tiles and the panel's bottom ${phase}`,
            Math.abs(gapAbove - gapBelow) <= 1, {gapAbove, gapBelow});
    };
    const afterChildStyles = async () => {
        await new Promise(resolve => GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            resolve();
            return GLib.SOURCE_REMOVE;
        }));
        await paintFrame();
    };
    const invalidations = [];
    const restoreInvalidationHooks = [];
    const watchPageInvalidations = target => {
        invalidations.length = 0;
        for (const method of ['_markPageDirty', '_invalidatePageGeometry', '_invalidatePage']) {
            const original = target[method];
            if (typeof original !== 'function')
                continue;
            const own = Object.hasOwn(target, method);
            target[method] = function (...args) {
                const stack = new Error().stack.trimEnd().split('\n').slice(1, 6).join('\n');
                invalidations.push({method, stack});
                return original.apply(this, args);
            };
            restoreInvalidationHooks.push(() => {
                if (own)
                    target[method] = original;
                else
                    delete target[method];
            });
        }
    };
    const unwatchPageInvalidations = () => {
        for (const restore of restoreInvalidationHooks.splice(0))
            restore();
    };
    const measureSwitch = async (entering, warm = false) => {
        const fromChild = focus() !== qs.actor && focus() && qs.actor.contains(focus());
        const firstTile = grid.get_children().find(tile => tile.visible && editor._records.get(tile)?.id);
        const stockIds = ['wifi', 'wired', 'bluetooth', 'nm-bluetooth', 'dark-mode', 'night-light', 'dnd', 'power-mode', 'airplane'];
        const stockTile = grid.get_children().reverse().find(tile => tile !== firstTile && tile.visible &&
            (!entering || tile.mapped) && stockIds.includes(editor._records.get(tile)?.id) &&
            !tile.hover && !tile.has_style_pseudo_class('hover') && !(focus() && tile.contains(focus())));
        check('qs-edit: an unfocused and unhovered stock tile is available to measure', !!stockTile);
        let stockStyles = 0, startMs, settled, geometryUpdates = 0, firstRestyled;
        let slowPath = 0;
        const labelSamples = [];
        const patchedGrids = new Map();
        const stockId = stockTile?.connect('style-changed', () => stockStyles++);
        const {_editGrid, _crossfade, _onLayoutSettled, _syncPageGeometry, _refreshPage} = editor;
        let requestTime;
        const styleChain = label => {
            const chain = [];
            for (let actor = label; actor; actor = actor.get_parent()) {
                if (actor instanceof St.Widget) {
                    chain.push({type: actor.constructor.name, styleClass: actor.get_style_class_name(),
                        pseudoClass: actor.get_style_pseudo_class()});
                }
                if (actor === slot)
                    break;
            }
            return chain;
        };
        const watchLabel = (label, replacement = false) => {
            const sample = {label, title: label.text, styles: 0, replacement,
                before: warm ? styleChain(label) : null};
            sample.styleId = label.connect('style-changed', () => {
                sample.styles++;
                if (warm)
                    firstRestyled ??= {sample, during: styleChain(label)};
            });
            sample.destroyId = label.connect('destroy', () => {
                sample.label = null;
                sample.styleId = 0;
            });
            labelSamples.push(sample);
            return sample;
        };
        for (const {button} of editor._catalogueEntries.values())
            watchLabel(button.child.get_last_child());
        editor._editGrid = function (style) {
            const catalogueGrid = _editGrid.call(this, style);
            if (style === 'andromeda-qs-edit-catalogue') {
                const addChild = catalogueGrid.add_child;
                patchedGrids.set(catalogueGrid, catalogueGrid.connect('destroy', () => patchedGrids.delete(catalogueGrid)));
                catalogueGrid.add_child = function (button) {
                    // Watch replacements before attaching them to the section.
                    const sample = watchLabel(button.child.get_last_child(), true);
                    const result = addChild.call(this, button);
                    if (warm && !sample.styles)
                        sample.before = styleChain(sample.label);
                    return result;
                };
            }
            return catalogueGrid;
        };
        editor._crossfade = function (toEdit) {
            startMs = (GLib.get_monotonic_time() - requestTime) / 1000;
            _crossfade.call(this, toEdit);
            checkSlot(toEdit ? 'while entering' : 'while leaving');
            check('qs-edit: Tab is consumed during the fade', this._editEvent({
                type: () => Clutter.EventType.KEY_PRESS, get_key_symbol: () => Clutter.KEY_Tab,
            }) === Clutter.EVENT_STOP);
            check('qs-edit: focus transfers at the start of the fade', toEdit ? focus() === this._back : !!focusTile());
            check('qs-edit: the measured tile is outside the focus target', stockTile !== focusTile());
        };
        editor._onLayoutSettled = function () {
            _onLayoutSettled?.call(this);
            settled = afterChildStyles();
        };
        try {
            let requestState;
            if (warm) {
                const pageGeometry = target => [target._scroll?.get_style(), target._body?.get_style(),
                    target._scroll?.gutter, target._pageMonitorIndex];
                editor._syncPageGeometry = function () {
                    const before = pageGeometry(this);
                    const result = _syncPageGeometry.call(this);
                    if (pageGeometry(this).some((value, index) => value !== before[index]))
                        geometryUpdates++;
                    return result;
                };
                editor._refreshPage = function () {
                    slowPath++;
                    return _refreshPage.call(this);
                };
                requestState = {
                    mounted: !!editor._pageMounted,
                    invalid: !!editor._pageInvalid,
                    build: !!editor._pageBuild,
                    dirty: !!editor._pageDirty,
                    geometryDirty: !!editor._pageGeometryDirty,
                };
            }
            requestTime = GLib.get_monotonic_time();
            if (entering)
                editor.enter();
            else
                editor.leave();
            check(`qs-edit: ${entering ? 'entry' : 'leave'} fade finishes`, await poll(() => !!settled, 5000));
            await settled;
            checkSlot(entering ? 'in edit mode' : 'after leave');
            check('qs-edit: slot returns to natural height and no clip', !slot.get_transition('height') &&
                !slot.min_height_set && !slot.natural_height_set && !slot.has_clip);
            check(`qs-edit: stock tile style changes on ${entering ? 'enter' : 'leave'}`,
                stockStyles <= (entering && !fromChild ? 1 : 0), {stockStyles, fromChild: !!fromChild}, true);
            const labelStyles = labelSamples.map(sample => sample.styles);
            const styleLimit = entering && warm ? 1 : 0;
            check(`qs-edit: catalogue label restyles at most ${styleLimit} on ${entering ? 'enter' : 'leave'}`,
                labelStyles.length > 0 && labelStyles.every(styles => styles <= styleLimit), {labelStyles}, true);
            if (entering && warm) {
                const generations = labelSamples.map(({title, replacement, styles}) => ({title, replacement, styles}));
                const sample = firstRestyled?.sample;
                const first = sample ? {title: sample.title, before: sample.before, during: firstRestyled.during,
                    after: sample.label ? styleChain(sample.label) : null} : null;
                check('qs-edit: warm entry reuses catalogue actors and geometry',
                    geometryUpdates === 0 && generations.every(({replacement}) => !replacement),
                    {geometryUpdates, requestState, slowPath, invalidations: [...invalidations],
                        generations, firstRestyled: first}, true);
                check('qs-edit: warm enter request to crossfade start at most 60 ms', startMs <= 60,
                    {ms: Math.round(startMs)}, true);
            } else if (entering)
                check('qs-edit: same-open enter request to crossfade start', Number.isFinite(startMs),
                    {ms: Math.round(startMs)}, true);
            if (!entering)
                check('qs-edit: focus is on a tile after leave', !!focusTile());
        } finally {
            if (warm) {
                delete editor._syncPageGeometry;
                delete editor._refreshPage;
                unwatchPageInvalidations();
            }
            for (const [catalogueGrid, destroyId] of patchedGrids) {
                catalogueGrid.disconnect(destroyId);
                delete catalogueGrid.add_child;
            }
            delete editor._editGrid;
            delete editor._crossfade;
            editor._onLayoutSettled = _onLayoutSettled;
            if (stockId)
                stockTile.disconnect(stockId);
            for (const sample of labelSamples) {
                if (sample.label) {
                    sample.label.disconnect(sample.styleId);
                    sample.label.disconnect(sample.destroyId);
                }
            }
        }
    };
    const overlayOffsets = (constraints = qs._overlay.get_constraints()) => {
        const {X, Y} = Clutter.BindCoordinate;
        const bindings = constraints.filter(constraint =>
            constraint instanceof Clutter.BindConstraint && constraint.source === qs._boxPointer);
        return [X, Y].map(axis => bindings.find(constraint => constraint.coordinate === axis)?.offset);
    };
    const gridGeometry = bindings => [...grid.get_transformed_position(), ...overlayOffsets(bindings)];
    let escapePresses = 0;
    let escapeReleased = false;
    // Observe the virtual keyboard's repeats before the editor's filter consumes them.
    const escapeObserver = Clutter.Event.add_filter(null, event => {
        const type = event.type();
        if ((type === Clutter.EventType.KEY_PRESS || type === Clutter.EventType.KEY_RELEASE) &&
            event.get_key_symbol() === Clutter.KEY_Escape) {
            if (type === Clutter.EventType.KEY_PRESS)
                escapePresses++;
            else
                escapeReleased = true;
        }
        return Clutter.EVENT_PROPAGATE;
    });
    const holdEscape = async () => {
        escapePresses = 0;
        escapeReleased = false;
        keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Escape, Clutter.KeyState.PRESSED);
        let repeated;
        try {
            repeated = await poll(() => escapePresses >= 3, 2500);
        } finally {
            keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Escape, Clutter.KeyState.RELEASED);
        }
        return await poll(() => escapeReleased) && repeated;
    };
    const waitForWarmup = async (predicate, label) => {
        const owner = editor._owner;
        const isActive = () => editor._enabled && !editor._dead && !!owner._styleOwner;
        const warmStart = GLib.get_monotonic_time();
        let lastProgress = warmStart;
        let lastState;
        let finished = false;
        const restoreSlices = [];
        try {
            // A slice can walk existing previews without changing the snapshot.
            for (const [target, method] of [[editor, '_prebuildSlice'], [owner, '_warmStyleSlice']]) {
                const original = target[method];
                const own = Object.hasOwn(target, method);
                target[method] = function (...args) {
                    try {
                        return original.apply(this, args);
                    } finally {
                        lastProgress = GLib.get_monotonic_time();
                    }
                };
                restoreSlices.push(() => {
                    if (own)
                        target[method] = original;
                    else
                        delete target[method];
                });
            }
            for (let now = warmStart; now - warmStart < 60_000_000; now = GLib.get_monotonic_time()) {
                if (!isActive())
                    break;
                if (predicate()) {
                    finished = true;
                    break;
                }
                // The stack is updated in place, including when its depth stays the same.
                const state = JSON.stringify([owner._styleWarmStack, editor._needsPrebuild,
                    editor._pageMounted, !!editor._pageBuild, editor._pageInvalid, editor._pageDirty,
                    editor._pageGeometryDirty, editor._previews.size, editor._catalogueEntries.size]);
                if (state !== lastState) {
                    lastState = state;
                    lastProgress = now;
                }
                if (now - lastProgress >= 5_000_000)
                    break;
                await wait(50);
            }
            finished ||= isActive() && predicate();
        } finally {
            for (const restore of restoreSlices)
                restore();
        }
        if (finished) {
            const ms = Math.round((GLib.get_monotonic_time() - warmStart) / 1000);
            log(`qs-edit: ${label} finished in ${ms} ms`);
        } else {
            // Name the gate that kept the prebuild or style warm-up from finishing.
            const actor = editor._menu?.actor;
            const canInspectActor = !!owner._styleOwner && !!actor && owner._alive(actor);
            log(`qs-edit prebuild diagnostic: ${JSON.stringify({label, open: qs.isOpen, enabled: editor._enabled,
                dead: editor._dead, staged: canInspectActor && !!actor.get_stage(), mounted: editor._pageMounted,
                invalid: !!editor._pageInvalid, build: !!editor._pageBuild, dirty: !!editor._pageDirty,
                geometryDirty: !!editor._pageGeometryDirty, warmStack: owner._styleWarmStack?.length ?? null,
                warmId: !!owner._styleWarmId, needsPrebuild: editor._needsPrebuild, canPrebuild: editor._canPrebuild,
                canWarm: canInspectActor && owner._canWarmStyle(), idleMs: owner._styleIdleMonitor?.get_idletime(),
                modalCount: Main.modalCount, startingUp: Main.layoutManager._startingUp,
                overview: Main.overview.visible, actorMapped: canInspectActor && actor.mapped})}`);
        }
        return finished;
    };
    try {
        desktopSettings.set_boolean('enable-animations', true);
        const monitor = Main.layoutManager.primaryMonitor;
        qsPointerDevice().notify_absolute_motion(GLib.get_monotonic_time(), monitor.x + 1, monitor.y + monitor.height - 2);
        qs.close({animate: false});
        // Judged by CPU time: wall time depends on the load and on which core the Shell gets (spec 23).
        const pressEdit = async (label, limit = Infinity) => {
            // schedstat's first field is CPU time for the calling thread in ns.
            const threadCpuNs = () =>
                Number(new TextDecoder().decode(GLib.file_get_contents('/proc/thread-self/schedstat')[1]).split(' ')[0]);
            qs.open();
            await wait(350);
            let painted = 0, cpuMs = null;
            const id = global.stage.connect('after-paint', (_stage, view) => {
                if (!painted && editor._page?.mapped && editor._page.peek_stage_views().includes(view)) {
                    painted = GLib.get_monotonic_time();
                    cpuMs = Math.round((threadCpuNs() - startCpu) / 1e6);
                }
            });
            const startCpu = threadCpuNs(), start = GLib.get_monotonic_time();
            try {
                feature._editButton.emit('clicked', 1);
                await poll(() => painted, 3000, 5);
            } finally {
                global.stage.disconnect(id);
            }
            const ms = painted ? Math.round((painted - start) / 1000) : null;
            log(`qs-edit: ${label} press to paint ms ${ms} cpu ms ${cpuMs}`);
            check(`qs-edit: ${label} press shows the Edit page`, ms !== null && cpuMs <= limit, {ms, cpuMs});
            await wait(600);
            qs.close({animate: false});
            await poll(() => !qs.actor.mapped && !editor.editing, 3000);
        };
        // Idle time alone never builds the Edit page. Its first press does. An earlier step may have pressed it.
        if (!editor._pageWanted) {
            await poll(() => !Main.layoutManager._startingUp, 30000);
            await wait(25000);
            check('qs-edit: no Edit page before the first press', !editor._page && !editor._needsPrebuild);
            await pressEdit('cold', 700);
        }
        const prebuilt = await waitForWarmup(() => !qs.isOpen && editor._prebuilt, 'idle prebuild and style warm-up');
        watchPageInvalidations(editor);
        check('qs-edit: idle prebuild and style warm-up finish while closed', prebuilt);
        if (!prebuilt)
            return;
        await pressEdit('warm');
        check('qs-edit: the page is warm again after leaving',
            await waitForWarmup(() => !qs.isOpen && editor._prebuilt, 'warm-up after leaving'));
        qs.open();
        await wait(350);
        checkSlot('with the live grid open');
        checkBuildRow('with the live grid open');
        await measureSwitch(true, true);
        const parkedPage = editor._page;
        const selectedId = editor._previews.keys().next().value;
        editor._previews.get(selectedId)?._button.emit('clicked', 1);
        const scroll = editor._scroll;
        const adjustment = scroll.vadjustment;
        const shortViewport = adjustment.upper <= adjustment.lower + adjustment.page_size;
        if (shortViewport) {
            // A tall work area can fit the whole catalogue. Give the reset check a scroll range.
            scroll.height = 200 * St.ThemeContext.get_for_stage(global.stage).scale_factor;
            await paintFrame();
        }
        adjustment.value = adjustment.upper - adjustment.page_size;
        check('qs-edit: selection and scroll are set before parking',
            !!selectedId && editor._selected === selectedId && adjustment.value > adjustment.lower);
        await measureSwitch(false);
        check('qs-edit: leave parks the page hidden', editor._page === parkedPage && !parkedPage.visible);
        await measureSwitch(true);
        check('qs-edit: parked page reopens at the top with no selection or history',
            editor._page === parkedPage && !editor._selected && adjustment.value === adjustment.lower &&
            !editor._history.length && !editor._resetOverlay && !editor._removeButton.reactive &&
            !editor._undoButton.reactive);
        if (shortViewport) {
            scroll.height = -1;
            await paintFrame();
        }
        await measureSwitch(false);
        let warmedAfterClose;
        for (let reopen = 1; reopen <= 2; reopen++) {
            qs.close({animate: false});
            await afterChildStyles();
            checkSlot(`after close ${reopen}`);
            if (reopen === 2) {
                warmedAfterClose = await waitForWarmup(() => editor._prebuilt, 'parked page style warm-up');
                watchPageInvalidations(editor);
                check('qs-edit: parked page style warm-up finishes after close', warmedAfterClose);
            }
            qs.open();
            await wait(350);
            checkSlot(`after reopen ${reopen}`);
        }
        for (const [key, name] of [[Clutter.KEY_Down, 'Down'], [Clutter.KEY_Tab, 'Tab']]) {
            editor._focusFirstTile();
            const from = focusTile();
            for (let attempt = 0; attempt < 4 && focusTile() === from; attempt++) {
                tapKey(keyboard, key);
                await wait(35);
            }
            check(`qs-edit: ${name} crosses tiles in the live grid`, !!from && !!focusTile() && focusTile() !== from);
        }
        if (!warmedAfterClose)
            return;
        await measureSwitch(true, true);
        editor._resetButton.grab_key_focus();
        tapKey(keyboard, Clutter.KEY_Tab);
        check('qs-edit: Tab wraps within the edit page', await poll(() => focus() === editor._back));
        check('qs-edit: top bar', editor.editing && editor._back.visible &&
            editor._undoButton.visible && editor._removeButton.visible);
        const node = editor._current.get_theme_node();
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        check('qs-edit: current container radius and padding',
            node.get_border_radius(St.Corner.TOPLEFT) === 28 * scale &&
            node.get_padding(St.Side.TOP) === 10 * scale);
        const entry = editor._layout.order.find(({id}) => id !== 'screenshot' && !editor._owned.has(id) &&
            editor._previews.has(id) &&
            [...editor._records.values()].some(record => record.id === id && record.actor.get_parent() === grid));
        check('qs-edit: editable tile exists', !!entry);
        const catalogueButtons = () => editor._available.get_children()
            .flatMap(section => section.get_children()[1].get_children());
        const sameCatalogue = before => {
            const after = catalogueButtons();
            return after.length === before.length && after.every((button, index) => button === before[index]);
        };
        const addable = (id, value) => {
            const entry = editor._catalogueEntries.get(id);
            return !!entry && entry.button.reactive === value && entry.button.can_focus === value &&
                entry.button.opacity === (value ? 255 : 97) && entry.badge.visible === value;
        };
        const initialCatalogue = catalogueButtons();
        editor._render();
        check('qs-edit: unchanged render keeps catalogue actors', sameCatalogue(initialCatalogue));
        editor._previews.get(entry.id)._button.emit('clicked', 1);
        check('qs-edit: selection keeps catalogue actors', sameCatalogue(initialCatalogue));
        await wait(100);
        check('qs-edit: selected ring', editor._previews.get(entry.id)._button
            .has_style_class_name('andromeda-qs-edit-selected'));
        await shot('qs-edit', qs._boxPointer);
        await qsEditDragOut(editor, qs, settings, check, scale, keyboard);
        const beforeResize = catalogueButtons();
        editor.resize(entry.id);
        check('qs-edit: resize keeps catalogue actors', sameCatalogue(beforeResize));
        let currentEntry = editor._layout.order.find(e => e.id === entry.id);
        for (let tries = 0; currentEntry && currentEntry.size !== 'small' && tries < 3; tries++) {
            editor.resize(entry.id);
            currentEntry = editor._layout.order.find(e => e.id === entry.id);
        }
        await wait(350);
        const tile = [...editor._records.values()].find(record => record.id === entry.id)?.actor;
        check('qs-edit: four columns and small tile span', !!tile && currentEntry?.size === 'small' &&
            grid.layout_manager.nColumns === 4 && grid.layout_manager.get_child_meta(grid, tile).columnSpan === 1,
        tile ? {id: entry.id, size: currentEntry?.size ?? null} : `Missing tile record for ${entry.id}`);
        if (!tile)
            return;
        const beforeMove = catalogueButtons();
        editor.move(entry.id, 0);
        check('qs-edit: move first', editor._layout.order[0].id === entry.id);
        check('qs-edit: move keeps catalogue actors', sameCatalogue(beforeMove));
        editor.remove(entry.id);
        check('qs-edit: remove hides live tile', !tile.visible && !editor._layout.order.some(e => e.id === entry.id));
        check('qs-edit: remove keeps catalogue actors and restores the add badge',
            sameCatalogue(beforeMove) && addable(entry.id, true));
        const airplane = [...editor._records.values()].find(record => record.id === 'airplane');
        check('qs-edit: airplane catalog tile exists', !!airplane);
        if (editor._layout.order.some(e => e.id === 'airplane'))
            editor.remove('airplane');
        const beforeAdd = catalogueButtons();
        editor.add('airplane');
        const added = editor._layout.order.at(-1);
        check('qs-edit: catalog adds small', added?.id === 'airplane' && added.size === 'small',
            editor._layout.order.map(e => `${e.id}:${e.size}`).join(' '));
        check('qs-edit: add keeps catalogue actors and hides the add badge',
            sameCatalogue(beforeAdd) && addable('airplane', false));
        editor.undo();
        check('qs-edit: undo add', !editor._layout.order.some(e => e.id === 'airplane'));
        if (airplane) {
            const {actor} = airplane;
            const {title, gicon, icon_name: iconName} = actor;
            const entryButton = () => editor._catalogueEntries.get('airplane')?.button;
            const original = entryButton();
            const renamedTitle = `${title || 'Airplane Mode'} (probe)`;
            try {
                actor.title = renamedTitle;
                editor._render();
                const renamed = entryButton();
                check('qs-edit: a tile title change rebuilds the catalogue',
                    !!original && renamed !== original && renamed?.accessible_name === `Add ${renamedTitle}`);
                actor.gicon = new Gio.ThemedIcon({name: 'starred-symbolic'});
                editor._render();
                const iconChanged = entryButton();
                // Spec 90: animated tiles show Andromeda's owned catalogue icon, so a stock icon
                // write on the tile must not replace it.
                check('qs-edit: an animated tile icon change keeps its owned catalogue icon',
                    !!renamed && iconChanged === renamed &&
                    !!(function iconIn(a) {
                        return a instanceof St.Icon ? a : a?.get_children?.().map(iconIn).find(Boolean);
                    })(renamed)?.gicon?.get_file?.()?.get_basename?.()?.startsWith('andromeda-airplane-'));
            } finally {
                actor.title = title;
                actor.gicon = gicon;
                if (actor.icon_name !== iconName)
                    actor.icon_name = iconName;
                editor._render();
            }
        }
        editor._scroll.vadjustment.value = editor._scroll.vadjustment.upper;
        await wait(150);
        await shot('qs-edit-available', qs._boxPointer);
        editor.confirmReset();
        await wait(200);
        check('qs-edit: reset confirmation keeps QS open', !!editor._resetCard && qs.isOpen && editor.editing);
        check('qs-edit: reset confirmation focuses Cancel', global.stage.get_key_focus() === editor._resetCancel);
        check('qs-edit: held Escape dismisses only the reset confirmation and returns focus to Reset',
            await holdEscape() && !editor._resetCard && editor.editing && qs.isOpen && focus() === editor._resetButton);
        if (!editor.editing || !qs.isOpen)
            return;
        editor.confirmReset();
        editor._resetConfirm.emit('clicked', 1);
        await wait(250);
        check('qs-edit: reset keeps QS open and restores focus', qs.isOpen && editor.editing &&
            !editor._resetCard && global.stage.get_key_focus() === editor._resetButton);
        check('qs-edit: reset keeps Do Not Disturb and Keep awake small and retains known', editor._customized &&
            editor._layout.order.filter(e => e.size === 'small').map(e => e.id).join(',') === 'dnd,keep-display-on' &&
            editor._layout.known.includes(entry.id));
        editor.resize(entry.id);
        check('qs-edit: held Escape leaves edit mode, saves the layout and keeps QS open',
            await holdEscape() && !editor.editing && qs.isOpen && !editor._writeTimer &&
            editor._layout.order.find(e => e.id === entry.id)?.size === 'small' &&
            settings.get_string('qs-tiles') === JSON.stringify(editor._layout) &&
            grid.layout_manager.get_child_meta(grid, tile).columnSpan === 1);
        // The fade starts after first paint and motionTime scales 350ms to
        // 420ms before the user's animation factor. Shoot the settled panel.
        check('qs-edit: leave animation releases its height', await poll(() => !editor._page?.visible &&
            !slot.get_transition('height') && !slot.natural_height_set && !slot.has_clip, 5000));
        await afterChildStyles();
        checkSlot('after leaving the edited layout');
        checkBuildRow('after applying the edited layout');
        await shot('qs-small-tiles', qs._boxPointer);

        await qsEditDragOwnership(editor, qs, settings, check, keyboard);

        editor.enter();
        if (await poll(() => editor.editing && !!editor._gridState && !editor._crossfading)) {
            editor.confirmReset();
            // Model the remapped key without changing the probe session's keymap.
            const remapped = (type, key) => ({type: () => type, get_key_symbol: () => key,
                get_key_code: () => 66, get_source_device: () => null});
            const dismissedReset = editor._escapeEvent(remapped(Clutter.EventType.KEY_PRESS, Clutter.KEY_Escape)) ===
                Clutter.EVENT_STOP && !editor._resetCard && editor.editing;
            try {
                tapKey(keyboard, Clutter.KEY_Escape);
                check('qs-edit: a fresh Escape leaves edit mode while the remapped Escape is held',
                    dismissedReset && await poll(() => !editor.editing) && qs.isOpen);
            } finally {
                editor._escapeEvent(remapped(Clutter.EventType.KEY_RELEASE, Clutter.KEY_Caps_Lock));
            }
        } else {
            check('qs-edit: edit mode is active for the held Escape race', false);
        }

        const liveGridOpen = qs.isOpen && !editor.editing;
        tapKey(keyboard, Clutter.KEY_Escape);
        check('qs-edit: Escape closes QS outside edit mode',
            liveGridOpen && await poll(() => !qs.isOpen && !qs.actor.mapped));
        qs.open();
        await wait(350);

        // A real external indicator exercises _completeAddItem's synchronous stock
        // span write as well as the later child-added classification.
        const indicator = new St.BoxLayout();
        const pageBeforeExternal = editor._page;
        const external = new QuickToggle({title: 'Probe external tile', icon_name: 'starred-symbolic'});
        try {
            indicator.quickSettingsItems = [external];
            Main.panel.statusArea.quickSettings.addExternalIndicator(indicator);
            await wait(200);
            await afterChildStyles();
            const externalId = editor._records.get(external)?.id;
            check('qs-edit: external tile discovered live', externalId?.startsWith('ext:') && external.visible &&
                editor._layout.order.some(e => e.id === externalId) &&
                grid.layout_manager.get_child_meta(grid, external).columnSpan === 2);
            checkBuildRow('after adding an external tile');
            check('qs-edit: new tile leaves the parked catalogue untouched',
                editor._page === pageBeforeExternal && !editor._catalogueEntries.has(externalId));
            editor.enter();
            check('qs-edit: a tile added while parked appears on the next entry',
                await poll(() => editor.editing && !grid.visible && editor._page === pageBeforeExternal &&
                    editor._previews.get(externalId)?._label.text === external.title &&
                    editor._catalogueEntries.has(externalId), 5000));
            editor.leave(false);
            editor.remove(externalId);
        } finally {
            external.destroy();
            indicator.destroy();
        }

        await afterChildStyles();
        await paintFrame();
        // The allocation constraint reads the detached stock bindings while the feature is enabled.
        const withSlot = gridGeometry(feature._overlayBindings);
        const gridIndex = editor._gridBoxIndex;
        const gridState = () => [grid.y_align, grid.y_expand, grid.opacity, grid.visible, grid.reactive,
            grid.pivot_point.x, grid.pivot_point.y];
        const beforeDisable = gridState();
        editor.enter();
        check('qs-edit: disable starts with Quick Settings open in edit mode',
            await poll(() => qs.isOpen && editor.editing && !grid.visible, 5000));
        settings.set_boolean('quick-settings-enabled', false);
        await wait(250);
        check('qs-edit: disable restores two columns', grid.layout_manager.nColumns === 2);
        check('qs-edit: disable restores the grid index and state', grid.get_parent() === qs.box &&
            qs.box.get_child_at_index(gridIndex) === grid && gridState().every((value, i) => value === beforeDisable[i]));
        const restoredOffsets = overlayOffsets();
        check('qs-edit: stock overlay offsets stay finite before reopening',
            restoredOffsets.every(Number.isFinite), restoredOffsets);
        qs.open({animate: false});
        // Allocation queues the stock offset updates for the following redraw.
        await afterChildStyles();
        await paintFrame();
        const withoutSlot = gridGeometry();
        check('qs-edit: grid stage position and stock overlay offsets agree with the editor off',
            withSlot.every(Number.isFinite) && withoutSlot.every(Number.isFinite) &&
            withSlot.every((value, i) => Math.abs(value - withoutSlot[i]) <= 1), {withSlot, withoutSlot});
        settings.set_boolean('quick-settings-enabled', true);
        await featureReady(ext, 'quick-settings');
        feature = ext.stateObj._features.get('quick-settings');
        check('qs-edit: Edit tiles stays hidden until the slot is installed',
            qs.isOpen && !feature._edit?._slot && feature._editButton?.visible === false);
        qs.close({animate: false});
        const slotInstalled = await poll(() => feature._edit?._slot, 5000);
        editor = feature._edit;
        check('qs-edit: Edit tiles is shown after the slot is installed', slotInstalled && feature._editButton?.visible);
        if (!slotInstalled)
            return;
        check('qs-edit: enable restores saved small tile', await poll(() => grid.layout_manager.nColumns === 4 &&
            editor._layout.order.find(e => e.id === entry.id)?.size === 'small' &&
            grid.layout_manager.get_child_meta(grid, tile).columnSpan === 1, 5000));

        await pressEdit('re-enabled');
        check('qs-edit: re-enabled editor parks a new page',
            await waitForWarmup(() => editor._prebuilt, 're-enabled editor prebuild and style warm-up'));
        const pageBeforeDisable = editor._page;
        let pageDestroyed = false;
        pageBeforeDisable?.connect('destroy', () => (pageDestroyed = true));
        settings.set_boolean('quick-settings-enabled', false);
        await wait(250);
        check('qs-edit: disabling while parked destroys the page and restores the grid',
            pageDestroyed && !editor._page && !editor._slot && grid.get_parent() === qs.box);
        settings.set_boolean('quick-settings-enabled', true);
        await featureReady(ext, 'quick-settings');
        editor = ext.stateObj._features.get('quick-settings')._edit;

        // Exercise grid-first logout order on a separate stock popup so the
        // panel's real Quick Settings stays available for subsequent steps.
        const logoutMenu = new QuickSettingsMenu(qs.sourceActor, 2);
        logoutMenu.actor.hide();
        Main.uiGroup.add_child(logoutMenu.actor);
        const logoutGrid = logoutMenu._grid;
        const logoutEditor = new editor.constructor({_menu: logoutMenu, _grid: logoutGrid}, settings);
        try {
            logoutEditor.enable();
            const logoutSlot = logoutEditor._slot;
            let slotDestroyed = false;
            logoutSlot.connect('destroy', () => (slotDestroyed = true));
            logoutGrid.destroy();
            logoutSlot.notify('x');
            logoutSlot.notify('y');
            logoutEditor.destroy();
            check('qs-edit: grid-first logout discards the slot without restoring the grid',
                logoutEditor._dead && !logoutEditor._slot && slotDestroyed && logoutMenu.box.get_n_children() === 0);
        } finally {
            logoutEditor.destroy();
            // Stock QuickSettingsMenu adds a focus group and connects system-modal-opened in its
            // constructor; neither is undone by destroy(), so later modals would close a disposed menu.
            global.focus_manager.remove_group(logoutMenu.actor);
            logoutMenu.destroy();
            Main.layoutManager.disconnectObject(logoutMenu);
        }
        await qsEditBackAfterAdd(editor, qs, settings, check);
    } finally {
        unwatchPageInvalidations();
        Clutter.Event.remove_filter(escapeObserver);
        editor?.leave(false);
        qs.close({animate: false});
        qsPointer?.notify_absolute_motion(GLib.get_monotonic_time(), ...savedPointer);
        settings.set_boolean('quick-settings-enabled', true);
        settings.set_string('qs-tiles', saved);
        desktopSettings.set_value('enable-animations', savedAnimations);
        await wait(250);
    }
}

export {qsDetailsMemory, qsEdit, qsLabelMarquee, qsPowerMenuWidth, shadeReveals};
