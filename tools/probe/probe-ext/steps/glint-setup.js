import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';
import {ensureActorVisibleInScrollView} from 'resource:///org/gnome/shell/misc/animationUtils.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {
    bouncerKeyboardDevice,
    featureReady,
    log,
    magicPointerDesktop,
    magicPointerOpen,
    magicPointerUntil,
    magicPointerUsesSystemCursor,
    mainLoopQuiet,
    mode,
    outputPeriodMs,
    paintFrame,
    poll,
    prepareTimedWindow,
    probeScale,
    samplePercentile,
    shellErrorsMatching,
    shellLogOffset,
    shot,
    tapBouncerKey,
    wait,
} from '../common.js';

// Rev AT. Both schemes at the current scale; PROBE_SETUP_SWEEP opts into 1 and 1.667.
async function magicPointerSetupFlow(ext, check) {
    check('mp-setup: isolated settings', GLib.getenv('GSETTINGS_BACKEND') === 'keyfile');
    await magicPointerDesktop(ext, check, 'mp-setup');
    const {chromiumInstallMethod} = await import(`file://${ext.path}/lib/chromiumInstall.js`);
    const installMethod = chromiumInstallMethod();
    const settings = ext.stateObj._settings;
    const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const keys = ['magic-pointer-enabled', 'magic-pointer-setup-done', 'magic-pointer-wiggle',
        'magic-pointer-sensitivity', 'magic-pointer-assistant', 'cursor-shake-enabled', 'magic-pointer-vision-device'];
    const saved = new Map(keys.map(key => [key, settings.get_user_value(key)]));
    const savedScheme = desktop.get_value('color-scheme');
    const savedAnimations = desktop.get_value('enable-animations');
    const logStart = shellLogOffset();
    const walk = actor => [actor, ...actor.get_children().flatMap(walk)];
    const seat = global.stage.context.get_backend().get_default_seat();
    const pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const timelines = [];
    const sameColor = (a, b) => ['red', 'green', 'blue', 'alpha'].every(key => a[key] === b[key]);
    const corners = (actor, expected, scale) => [St.Corner.TOPLEFT, St.Corner.TOPRIGHT,
        St.Corner.BOTTOMRIGHT, St.Corner.BOTTOMLEFT].every((corner, i) =>
        Math.abs(actor.get_theme_node().get_border_radius(corner) - expected[i] * scale) <= 1);
    const motion = async (x, y) => {
        pointer.notify_absolute_motion(GLib.get_monotonic_time(), x, y);
        await wait(60);
    };
    let paintSample = null;
    const paintId = global.stage.connect('after-paint', () => {
        if (paintSample && paintSample.banner.paintCount !== paintSample.count) {
            paintSample.count = paintSample.banner.paintCount;
            paintSample.times.push(paintSample.banner.lastPaintUs / 1000);
        }
    });
    const startPaintSample = banner => {
        paintSample = {banner, count: banner.paintCount, times: []};
    };
    const checkPaintSample = name => {
        const {times} = paintSample;
        paintSample = null;
        const medianPaintMs = samplePercentile(times, 0.5) ?? null;
        const p90PaintMs = samplePercentile(times, 0.9) ?? null;
        const periodMs = outputPeriodMs();
        check(`${name}: median < 8ms and p90 < one output period`,
            times.length > 3 && medianPaintMs < 8 && p90PaintMs < periodMs,
            {frames: times.length, medianPaintMs, p90PaintMs, maxPaintMs: Math.max(0, ...times), periodMs}, true);
    };
    const measureFirstTab = async (root, actor, banner, tag) => {
        const stage = global.stage;
        const timeline = banner._timeline;
        const area = banner._area;
        const observer = {};
        let idleId = 0;
        bouncerKeyboardDevice();
        // Freeze the banner and drain the provider change so any repaint is from Tab.
        timeline.pause();
        try {
            await prepareTimedWindow();
            const view = actor.peek_stage_views()[0];
            const periodMs = view ? 1000 / view.get_refresh_rate() : outputPeriodMs();
            const paintCount = banner.paintCount;
            let pressUs = 0, updateUs = 0, relayouts = 0;
            let gapMs = null, frameMs = null;
            root.connectObject('captured-event', (_root, event) => {
                if (!pressUs && stage.key_focus === actor && event.type() === Clutter.EventType.KEY_PRESS &&
                    event.get_key_symbol() === Clutter.KEY_Tab) {
                    pressUs = GLib.get_monotonic_time();
                    // Time until the main loop can dispatch again, even if Tab stops bubbling.
                    idleId = GLib.idle_add(GLib.PRIORITY_HIGH, () => {
                        idleId = 0;
                        gapMs = (GLib.get_monotonic_time() - pressUs) / 1000;
                        return GLib.SOURCE_REMOVE;
                    });
                }
                return Clutter.EVENT_PROPAGATE;
            }, observer);
            stage.connectObject('before-update', (_stage, updatingView) => {
                if (pressUs && updatingView === view && frameMs === null)
                    updateUs = GLib.get_monotonic_time();
            }, 'after-paint', (_stage, paintedView) => {
                if (updateUs && paintedView === view && frameMs === null)
                    frameMs = (GLib.get_monotonic_time() - updateUs) / 1000;
            }, observer);
            area.connectObject('queue-relayout', () => relayouts++, observer);
            await tapBouncerKey(Clutter.KEY_Tab);
            await poll(() => frameMs !== null && gapMs !== null, 500);
            const repaints = banner.paintCount - paintCount;
            check(`mp-setup ${tag}: first Tab main-loop gap < 50ms`, gapMs !== null && gapMs < 50, {gapMs}, true);
            check(`mp-setup ${tag}: first Tab frame fits one output period without illustration relayout or repaint`,
                frameMs !== null && frameMs < periodMs && relayouts === 0 && repaints === 0,
                {frameMs, periodMs, relayouts, repaints}, true);
        } finally {
            if (idleId)
                GLib.source_remove(idleId);
            root.disconnectObject(observer);
            stage.disconnectObject(observer);
            area.disconnectObject(observer);
            timeline.start();
        }
    };
    let feature = null;
    let restoreScale = null;
    let buttonDown = false;
    try {
        desktop.set_boolean('enable-animations', true);
        await magicPointerUntil(check, 'mp-setup: animations enabled', () => St.Settings.get().enable_animations);
        settings.set_boolean('magic-pointer-enabled', true);
        await featureReady(ext, 'magic-pointer');
        feature = ext.stateObj._features.get('magic-pointer');
        const overlay = feature._overlay;
        const sweep = GLib.getenv('PROBE_SETUP_SWEEP') === '1';
        const requested = GLib.getenv('PROBE_SCALE');
        const currentScale = () => global.display.get_monitor_scale(Main.layoutManager.primaryIndex);
        const scales = sweep ? [1, 1.667] : [requested ? Number(requested) : currentScale()];
        let canonical = false;
        for (const requestedScale of scales) {
            if (Math.abs(currentScale() - requestedScale) >= 0.01)
                restoreScale = await probeScale(check, requestedScale);
            check(`mp-setup: measured scale ${requestedScale} available`, Math.abs(currentScale() - requestedScale) < 0.01,
                {applied: currentScale()});
            for (const scheme of ['light', 'dark']) {
                const tag = `${scheme}-${requestedScale}`;
                const schemeStart = GLib.get_monotonic_time();
                desktop.set_string('color-scheme', scheme === 'dark' ? 'prefer-dark' : 'default');
                await magicPointerUntil(check, `mp-setup ${tag}: scheme applied`, () => {
                    const colors = ext.stateObj._features.get('dynamic-color');
                    return !!colors?._shellKey && !colors._pendingWork?.size &&
                        colors._themeContext.get_theme() === colors._installedTheme &&
                        JSON.parse(colors._shellKey)[5] === (scheme === 'light');
                }, () => ({}), 30000);
                // The overlay's first paint is measured on a settled shell: the scheme switch's restyles are
                // timed by PROBE_MODE=scheme-switch.
                const appliedMs = Math.round((GLib.get_monotonic_time() - schemeStart) / 1000);
                const {quietFrom, gaps} = await mainLoopQuiet(GLib.get_monotonic_time());
                log(`mp-setup ${tag}: scheme switch applied in ${appliedMs} ms, settled in ${
                    Math.round((quietFrom - schemeStart) / 1000)} ms ${JSON.stringify({gaps})}`);
                await wait(350);
                settings.set_boolean('magic-pointer-setup-done', false);
                settings.set_boolean('magic-pointer-wiggle', false);
                await prepareTimedWindow();
                await magicPointerOpen(feature, check, `mp-setup ${tag}`, {setup: true});
                const setup = overlay._setupFlow;
                const scale = overlay._scale;
                check(`mp-setup ${tag}: root shows real cursor during setup`,
                    magicPointerUsesSystemCursor(overlay));
                await wait(200);
                const actor = setup.actor;
                const [hasHigh, high] = actor.get_theme_node().lookup_color('-mp-surfaceContainerHigh', true);
                check(`mp-setup ${tag}: card width 396 and radius 28`,
                    actor.width === 396 * scale &&
                    corners(actor, [28, 28, 28, 28], scale) && hasHigh && sameColor(actor.get_theme_node().get_background_color(), high),
                {width: actor.width / scale, height: actor.height / scale});
                check(`mp-setup ${tag}: card placement and height limit`,
                    Math.abs(actor.x - (overlay._monitor.width - actor.width - 24 * scale)) <= 1 &&
                    actor.y === Main.panel.height + 8 * scale && actor.height <= overlay._monitor.height - 16 * scale);
                check(`mp-setup ${tag}: card has focus without focusing a button`, global.stage.key_focus === actor &&
                    !walk(actor).some(child => child instanceof St.Button && child.has_key_focus()));
                await motion(overlay._monitor.x + 4, overlay._monitor.y + 4);
                await motion(overlay._monitor.x + 4, overlay._monitor.y + 4);
                // Screens: intro, assistant, sign-in (13 Rev AG), wiggle permission, trial.
                for (let step = 0; step < 5; step++) {
                    if (setup._step !== step)
                        setup._screen(step);
                    await wait(80);
                    const title = walk(actor).find(child => child.has_style_class_name?.('andromeda-magic-setup-title'));
                    const buttons = walk(actor).filter(child => child.has_style_class_name?.('andromeda-magic-setup-button'));
                    const [, primary] = actor.get_theme_node().lookup_color('-mp-primary', true);
                    const [, onPrimary] = actor.get_theme_node().lookup_color('-mp-onPrimary', true);
                    check(`mp-setup ${tag} screen ${step + 1}: title and filled buttons`,
                        global.stage.key_focus === actor && title.clutter_text.get_line_alignment() === Pango.Alignment.LEFT && buttons.length === 2 &&
                        buttons.every(button => sameColor(button.get_theme_node().get_background_color(), primary) &&
                            sameColor(button.get_theme_node().get_foreground_color(), onPrimary) &&
                            Math.abs(button.height - 40 * scale) <= 1 && corners(button, [20, 20, 20, 20], scale)));
                    if (step === 1) {
                        const rows = walk(actor).filter(child => child.accessible_role === Atk.Role.RADIO_BUTTON);
                        check(`mp-setup ${tag}: rounded radio rows`, rows.length === 3 &&
                            rows.every((row, i) => row.height === 56 * scale && corners(row,
                                i === 0 ? [16, 16, 4, 4] : i === 2 ? [4, 4, 16, 16] : [4, 4, 4, 4], scale)) &&
                            !walk(actor).some(child => /[◉○]/.test(child.label ?? '')));
                        const radios = walk(actor).filter(child => child.has_style_class_name?.('andromeda-magic-setup-radio'));
                        const dots = walk(actor).filter(child => child.has_style_class_name?.('andromeda-magic-setup-radio-dot'));
                        check(`mp-setup ${tag}: real 20px radio rings and 10px dots`,
                            radios.every(radio => radio.width === 20 * scale && radio.height === 20 * scale) &&
                            dots.every(dot => dot.width === 10 * scale && dot.height === 10 * scale) &&
                            rows.filter(row => row.get_accessible().ref_state_set().contains_state(Atk.StateType.CHECKED)).length === 1);
                    }
                    const banner = setup._banner;
                    if (banner) {
                        const scene = step === 0 ? 'pointer' : step === 3 ? 'wiggle' : 'try';
                        const timeline = banner._timeline;
                        timelines.push(timeline);
                        check(`mp-setup ${tag} screen ${step + 1}: scene and duration`, banner._scene === scene &&
                            (scene === 'try' || Math.abs(timeline.get_duration() - (scene === 'pointer' ? 216 : 140) * 1000 / 30) < 1));
                        check(`mp-setup ${tag} screen ${step + 1}: timeline runs and banner is 348:216`, timeline.is_playing() &&
                            Math.abs(banner.width / banner.height - 348 / 216) < 0.001 &&
                            corners(banner, [16, 16, 16, 16], scale));
                        if (scene === 'try') {
                            await magicPointerUntil(check, `mp-setup ${tag}: idle ghost starts before the first sample`,
                                () => setup._detector.lastSampleTime === null && banner._tryFrame.idleAge > 1800,
                                () => ({idleAge: banner._tryFrame.idleAge, lastSample: setup._detector.lastSampleTime}), 500);
                        }
                        check(`mp-setup ${tag}: selected provider reaches Cairo`, banner._provider.id === setup._provider.id &&
                            banner._provider.palette.length === 4);
                        const providerId = settings.get_string('magic-pointer-assistant');
                        const alternate = providerId === 'claude' ? 'gemini' : 'claude';
                        settings.set_string('magic-pointer-assistant', alternate);
                        check(`mp-setup ${tag}: live provider change repaints same banner`,
                            banner._provider.id === alternate && banner._timeline === timeline);
                        settings.set_string('magic-pointer-assistant', providerId);
                        const [, themePrimary] = banner.get_theme_node().lookup_color('-mp-primary', true);
                        check(`mp-setup ${tag}: theme roles reach Cairo`, banner._colors &&
                            Math.abs(banner._colors.primary[0] - themePrimary.red / 255) < 0.001);
                        if (step === 0) {
                            check(`mp-setup ${tag}: control hidden without hover or focus`, banner._play.opacity === 0);
                            await measureFirstTab(overlay._root, actor, banner, tag);
                            const focus = global.stage.key_focus;
                            const focused = focus instanceof St.Button && actor.contains(focus);
                            check(`mp-setup ${tag}: Tab reaches a button`, focused);
                            const ring = focused ? focus.get_theme_node().get_box_shadow() : null;
                            const ringColor = focus === banner._play ? {red: 255, green: 255, blue: 255, alpha: 255} : primary;
                            check(`mp-setup ${tag}: first Tab shows the inset focus ring`, ring?.inset && ring.blur === 0 &&
                                ring.spread === 2 * scale && sameColor(ring.color, ringColor));
                            banner._play.grab_key_focus();
                            check(`mp-setup ${tag}: focus shows pause control`, banner._play.opacity === 255 &&
                                banner._play.accessible_name === 'Pause animation');
                            banner._play.emit('clicked', 1);
                            const pausedFrame = banner._frame;
                            await wait(80);
                            check(`mp-setup ${tag}: pause freezes frame`, !timeline.is_playing() &&
                                banner._frame === pausedFrame && banner._play.accessible_name === 'Play animation');
                            banner._play.emit('clicked', 1);
                            check(`mp-setup ${tag}: play resumes timeline`, timeline.is_playing());
                            actor.grab_key_focus();
                        }
                        await prepareTimedWindow();
                        startPaintSample(banner);
                        await wait(500);
                        checkPaintSample(`mp-setup ${tag} screen ${step + 1}: per-frame paint`);
                        if (scene !== 'try') {
                            // End on the rest frame for the full-card shot.
                            for (const frame of scene === 'pointer' ? [20, 50, 170, 94] : [24, 44, 118]) {
                                const beforeSeek = banner.paintCount ?? 0;
                                banner.drawFrame(frame);
                                await paintFrame();
                                const paints = (banner.paintCount ?? 0) - beforeSeek;
                                check(`mp-setup ${tag} ${scene} frame ${frame}: seek paints the requested frame`,
                                    paints > 0 && banner._frame === frame && !timeline.is_playing(), {paints}, true);
                                if (mode === 'shots')
                                    await shot(`mp-setup-${scene}-f${frame}-${tag}`, banner, 0);
                            }
                        }
                    }
                    if (mode === 'shots') {
                        await paintFrame();
                        await shot(`mp-setup-${step + 1}-${tag}`, actor, 0);
                        if (!canonical)
                            await shot(`mp-setup-${step + 1}`, actor, 0);
                    }
                    if (step < 4 && banner) {
                        const timeline = banner._timeline;
                        timeline.start();
                        setup._screen(step + 1);
                        check(`mp-setup ${tag}: screen ${step + 1} timeline stops on cut`, !timeline.is_playing());
                    }
                }
                canonical = true;
                const slider = setup._slider;
                check(`mp-setup ${tag}: slider accessible name and touch height`,
                    slider.accessible_name === 'Cursor wiggling sensitivity' && slider.height === 44 * scale &&
                    walk(actor).some(child => child.accessible_name === 'Decrease sensitivity') &&
                    walk(actor).some(child => child.accessible_name === 'Increase sensitivity'));
                for (let level = 0; level <= 3; level++) {
                    slider.level = level;
                    check(`mp-setup ${tag}: stop ${level} persists`, settings.get_int('magic-pointer-sensitivity') === level);
                }
                slider.level = 0;
                walk(actor).find(child => child.accessible_name === 'Increase sensitivity').emit('clicked', 1);
                check(`mp-setup ${tag}: plus moves one stop`, slider.level === 1);
                walk(actor).find(child => child.accessible_name === 'Decrease sensitivity').emit('clicked', 1);
                check(`mp-setup ${tag}: minus moves one stop`, slider.level === 0);
                slider.grab_key_focus();
                ensureActorVisibleInScrollView(setup._scroll, slider);
                await wait(200);
                await tapBouncerKey(Clutter.KEY_Right);
                check(`mp-setup ${tag}: arrow moves one stop`, slider.level === 1 && settings.get_int('magic-pointer-sensitivity') === 1);
                const [sx, sy] = slider.get_transformed_position();
                const [sw, sh] = slider.get_transformed_size();
                await motion(sx + 2 * scale, sy + sh / 2);
                buttonDown = true;
                pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
                await wait(60);
                check(`mp-setup ${tag}: click chooses stop`, slider.level === 0);
                await motion(sx + sw - 2 * scale, sy + sh / 2);
                // Reverse within the last stop so sensitivity changes cannot reset the detector.
                for (let i = 0; i < 8; i++)
                    await motion(sx + sw - (2 + i % 2 * 24) * scale, sy + sh / 2);
                check(`mp-setup ${tag}: slider drag ignores trial wiggles`,
                    setup._detector._pressed && !setup._banner._chip?.visible);
                await motion(sx + sw - 2 * scale, sy + sh / 2);
                pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
                buttonDown = false;
                await wait(80);
                check(`mp-setup ${tag}: drag chooses stop and releases grab`, slider.level === 3 && !slider._grab &&
                    settings.get_int('magic-pointer-sensitivity') === 3 && !setup._detector._pressed);
                slider.level = 1;
                await motion(sx + sw / 2, sy + sh / 2);
                pointer.notify_discrete_scroll(GLib.get_monotonic_time(), Clutter.ScrollDirection.UP, Clutter.ScrollSource.WHEEL);
                await wait(80);
                check(`mp-setup ${tag}: scroll moves one stop`, slider.level === 2 && settings.get_int('magic-pointer-sensitivity') === 2,
                    {level: slider.level, saved: settings.get_int('magic-pointer-sensitivity')});
                pointer.notify_discrete_scroll(GLib.get_monotonic_time(), Clutter.ScrollDirection.DOWN, Clutter.ScrollSource.WHEEL);
                await wait(80);
                check(`mp-setup ${tag}: reverse scroll moves one stop`, slider.level === 1 &&
                    settings.get_int('magic-pointer-sensitivity') === 1);

                const banner = setup._banner;
                const detector = setup._detector;
                const body = setup._status.text;
                slider.level = 0;
                check(`mp-setup ${tag}: recent pointer samples hide the idle ghost`,
                    detector.lastSampleTime !== null && banner._tryFrame.idleAge < 1800);
                await prepareTimedWindow();
                startPaintSample(banner);
                await magicPointerUntil(check, `mp-setup ${tag}: idle ghost returns with empty dots`, () => {
                    const phase = banner._frame % (6 * 180 + 1500);
                    return banner._tryFrame.idleAge >= 2300 && phase > 220 && phase < 760 &&
                        banner._tryFrame.turns === 6 && banner._tryFrame.pips.every(v => v < 0.01);
                });
                if (mode === 'shots')
                    await shot(`mp-setup-try-idle-${tag}`, banner, 0);
                const feedTurns = turns => {
                    detector.reset();
                    const start = GLib.get_monotonic_time() / 1000 - (turns + 1) * 20;
                    for (let i = 0; i <= turns + 1; i++)
                        detector.feed(i % 2 * 80, 0, start + i * 20, false);
                };
                feedTurns(4);
                await magicPointerUntil(check, `mp-setup ${tag}: four dots below trigger count`,
                    () => detector.chain === 4 && !banner._chip?.visible &&
                        banner._tryFrame.pips.every((v, i) => i < 4 ? v > 0.8 : v < 0.01),
                    () => ({chain: detector.chain, pips: banner._tryFrame.pips}), 250);
                banner._play.emit('clicked', 1);
                const pausedFrame = banner._frame;
                const pausedPips = [...banner._tryFrame.pips];
                if (mode === 'shots')
                    await shot(`mp-setup-try-four-turns-${tag}`, banner, 0);
                // Let the pause's own repaint settle before counting the sensitivity update.
                await paintFrame();
                const pausedPaints = banner.paintCount ?? 0;
                slider.level = 3;
                await wait(150);
                const sensitivityPaints = (banner.paintCount ?? 0) - pausedPaints;
                check(`mp-setup ${tag}: paused sensitivity repaints and holds the dot fills`,
                    banner._frame === pausedFrame && sensitivityPaints > 0 &&
                    banner._tryFrame.turns === 3 && banner._tryFrame.stroke === 24 &&
                    banner._tryFrame.pips.every((v, i) => v === pausedPips[i]), {paints: sensitivityPaints});
                slider.level = 0;
                banner._play.emit('clicked', 1);
                const beforeHit = banner._frame;
                feedTurns(6);
                check(`mp-setup ${tag}: wiggle chip appears during live playback`, banner._chip?.visible &&
                    setup._status.text === body && banner._frame === beforeHit && banner._timeline.is_playing());
                await paintFrame();
                const chip = banner._chip;
                const chipBox = chip?.allocation;
                const topInset = chipBox?.y1;
                const centerOffset = chipBox ? (chipBox.x1 + chipBox.x2 - banner.allocation.get_width()) / 2 : NaN;
                check(`mp-setup ${tag}: wiggle chip is centered 12px below the banner top`,
                    chip?.mapped && Math.abs(topInset - 12 * scale) <= 1 && Math.abs(centerOffset) <= 1,
                    {topInset, centerOffset, scale});
                await magicPointerUntil(check, `mp-setup ${tag}: hit fills all dots`,
                    () => banner._tryFrame.pips.every(v => v > 0.95), () => ({pips: banner._tryFrame.pips}), 500);
                if (mode === 'shots')
                    await shot(`mp-setup-try-triggered-${tag}`, banner, 0);
                await wait(Math.max(0, 1400 - (GLib.get_monotonic_time() / 1000 - banner._hitTime)));
                check(`mp-setup ${tag}: chip holds before 1500ms`, banner._chip?.visible);
                await magicPointerUntil(check, `mp-setup ${tag}: chip hides at 1500ms`, () => !banner._chip?.visible,
                    () => ({pending: !!banner._chipTimeout}), 300);
                checkPaintSample(`mp-setup ${tag}: live trial paint`);
                desktop.set_boolean('enable-animations', false);
                await magicPointerUntil(check, `mp-setup ${tag}: animations disabled`, () => !St.Settings.get().enable_animations);
                for (const step of [0, 3, 4]) {
                    setup._screen(step);
                    await paintFrame();
                    check(`mp-setup ${tag} screen ${step + 1}: trial filter follows screen`,
                        !!setup._eventFilter === (step === 4));
                    check(`mp-setup ${tag} screen ${step + 1}: no-animation rest frame`,
                        setup._banner._frame === (step === 0 ? 94 : step === 3 ? 118 : 0) &&
                        (step !== 4 || setup._banner._tryFrame.pips.every(v => v === 0)) &&
                        !setup._banner._timeline.is_playing() && !setup._banner._play.visible);
                }
                desktop.set_boolean('enable-animations', true);
                await magicPointerUntil(check, `mp-setup ${tag}: animations restored`, () => St.Settings.get().enable_animations);
                for (const [step, firstButton] of [['chromium', 'Continue anyway'], ['browser', 'Close']]) {
                    setup._screen(step);
                    await paintFrame();
                    if (installMethod) {
                        const children = walk(setup._content);
                        const labels = children.filter(child => child instanceof St.Button).map(button => button.label);
                        check(`mp-setup ${tag} ${step}: install button order`,
                            labels.length === 2 && labels[0] === firstButton && labels[1] === 'Install Chromium', {labels});
                        check(`mp-setup ${tag} ${step}: no Fedora install command`,
                            !children.some(child => child instanceof St.Label && child.text.includes('sudo dnf')));
                        const widths = children.slice(1).map(child => child.width);
                        check(`mp-setup ${tag} ${step}: content fits the card`,
                            widths.every(width => width <= setup._contentWidth), {widths, limit: setup._contentWidth});
                    }
                }
                setup._screen(3);
                const timeline = setup._banner._timeline;
                let openedPrefs = 0;
                const openPreferences = ext.stateObj.openPreferences;
                ext.stateObj.openPreferences = () => {
                    openedPrefs++;
                    check(`mp-setup ${tag}: prefs opens after shade and modal close`, !overlay._root && !overlay._setupFlow);
                };
                try {
                    walk(actor).find(child => child.accessible_name === 'Settings').emit('clicked', 1);
                    await magicPointerUntil(check, `mp-setup ${tag}: Settings callback fires`, () => openedPrefs === 1);
                    check(`mp-setup ${tag}: all timelines stopped after close`, !timeline.is_playing() &&
                        timelines.every(t => !t.is_playing()) && !setup.actor && !setup._detector && !setup._styleIdle && !setup._eventFilter &&
                        !settings.get_boolean('magic-pointer-setup-done'));
                } finally {
                    ext.stateObj.openPreferences = openPreferences;
                }
            }
            settings.set_string('magic-pointer-vision-device', 'off');
            feature.toggle();
            if (await feature._opening) {
                const {actor} = overlay._setupFlow;
                overlay._setupFlow._screen(4);
                const root = overlay._root;
                const grab = overlay._grab;
                const background = overlay._background;
                const content = background?.content;
                try {
                    walk(actor).find(child => child.label === 'Done').emit('clicked', 1);
                    await magicPointerUntil(check, 'mp-setup: Done reads pixels for selection', () => !!overlay._capture);
                    const texture = content?.get_texture();
                    const {index, x, y, width, height} = overlay._monitor;
                    const captureScale = overlay._captureScale;
                    const capture = overlay._capture;
                    check('mp-setup: Done keeps the opening snapshot and modal grab',
                        !!texture && overlay._background === background && background.content === content &&
                        overlay._root === root && root.get_paint_opacity() === 255 && overlay._grab === grab &&
                        !overlay._setupFlow && settings.get_boolean('magic-pointer-setup-done') && !!overlay._visionBytes && !!capture &&
                        captureScale >= global.display.get_monitor_scale(index) - 0.001 &&
                        capture.width === Math.min(Math.round(width * captureScale), texture.get_width() - Math.round(x * captureScale)) &&
                        capture.height === Math.min(Math.round(height * captureScale), texture.get_height() - Math.round(y * captureScale)),
                    {requestedScale, captureScale});
                } finally {
                    feature._setActive(false);
                }
            } else {
                check('mp-setup: setup opens for Done', false, {requestedScale});
            }
            await restoreScale?.();
            restoreScale = null;
        }
    } finally {
        global.stage.disconnect(paintId);
        feature?._setActive(false);
        if (buttonDown)
            pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
        await wait(80);
        pointer.run_dispose();
        desktop.set_value('color-scheme', savedScheme);
        desktop.set_value('enable-animations', savedAnimations);
        for (const [key, value] of saved) {
            if (value)
                settings.set_value(key, value);
            else
                settings.reset(key);
        }
        await featureReady(ext);
        await restoreScale?.();
    }
    const errors = shellErrorsMatching(logStart, /JS ERROR|CRITICAL|Can't update stage views/);
    check('mp-setup: no JS ERROR or CRITICAL', errors.length === 0, {errors});
}

export {magicPointerSetupFlow};
