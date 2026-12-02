import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

import {adjustAnimationTime} from 'resource:///org/gnome/shell/misc/animationUtils.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';

import {shellErrorLines} from './probe-ext/shellLog.js';

const PanelLeavePaintWitness = GObject.registerClass(
class PanelLeavePaintWitness extends Clutter.Effect {
    vfunc_paint(node, context, flags) {
        // Observe an actual paint of the icon inside the clone's source.
        this.painted = this.painted || this.checkPaint();
        super.vfunc_paint(node, context, flags);
    }
});

// runprobe.sh supplies an isolated settings backend for the whole Shell.
export async function panelArrivalProbe(ext, check, {paintFrame, poll, shot, mode}) {
    const runtime = ext.stateObj;
    const settings = runtime._settings;
    const focus = await runtime.featureReady('focus');
    const overflow = await runtime.featureReady('panel-overflow');
    const iconMotion = await runtime.featureReady('qs-icon-motion');
    const dynamicColor = await runtime.featureReady('dynamic-color');
    const focusIcon = focus._icon;
    const originalIcon = focusIcon.gicon;
    const focusView = () => iconMotion._topBarRecords.get(focusIcon)?.view;
    const bell = (await runtime.featureReady('notifications'))._panel.container;
    const panel = Main.panel;
    const box = panel._rightBox;
    const {container: quick, menu} = panel.statusArea.quickSettings;
    const chip = focus._panel.container;
    const originalTranslation = chip.translation_y;
    const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const motion = new Gio.Settings({schema_id: 'org.gnome.desktop.a11y.interface'});
    const notifications = new Gio.Settings({schema_id: 'org.gnome.desktop.notifications'});
    const animation = St.Settings.get();
    const keys = [[desktop, 'enable-animations'], [motion, 'reduced-motion'], [notifications, 'show-banners'],
        ...['focus-duration', 'focus-dnd', 'focus-pinned', 'focus-used', 'focus-end-time', 'focus-dnd-owned',
            'focus-phase', 'focus-round', 'focus-phase-duration', 'panel-overflow-enabled'].map(key => [settings, key])];
    const waitForAppReload = async () => {
        if (!await poll(() => !dynamicColor._appReload && !dynamicColor._appReloadPending, 4000))
            throw new Error('Timed out waiting to write reduced-motion after the dynamic color app reload');
    };
    await waitForAppReload();
    const saved = keys.map(([store, key]) => store.get_value(key));
    const setAnimations = async enabled => {
        desktop.set_boolean('enable-animations', enabled);
        check(`panel arrivals: animations ${enabled ? 'on' : 'off'}`, await poll(() =>
            animation.enable_animations === enabled && animation.reducedMotion !== St.ReducedMotion.REDUCE));
    };
    const rect = actor => {
        const {x1, x2, y1, y2} = actor.allocation;
        const origin = box.allocation;
        return [origin.x1 + x1, origin.x1 + x2, origin.y1 + y1, origin.y1 + y2];
    };
    const shots = new Set();
    const capture = async phase => {
        if (mode !== 'shots' || shots.has(phase))
            return;
        shots.add(phase);
        await shot(`panel-arrival-${phase}`, panel, 0);
    };
    let fixture, dummy, focusWitness, fractionalBase;
    try {
        motion.set_string('reduced-motion', 'no-preference');
        await setAnimations(false);
        focus.finish();
        focus.setPinned(false);
        focus.editDnd(false);
        await paintFrame();
        const order = box.get_children();
        const index = order.indexOf(chip);
        let inner = order.slice(0, index).reverse().find(actor =>
            actor !== overflow._dots.container && actor.mapped && actor.opacity > 0 && actor.allocation.get_width() > 0);
        if (!inner) {
            fixture = new PanelMenu.Button(0.5, 'Panel arrivals fixture', true);
            fixture.add_child(new St.Icon({icon_name: 'starred-symbolic', style_class: 'system-status-icon'}));
            panel.addToStatusArea(`${ext.uuid}-arrival-probe`, fixture, index, 'right');
            inner = fixture.container;
        }
        await setAnimations(true);
        menu.open({animate: false});
        await paintFrame();
        await paintFrame();
        check('panel arrivals: the Quick Settings menu is open', menu.isOpen && menu._boxPointer.mapped);
        check('panel arrivals: Focus starts unpinned and the bar is unclipped',
            !focus._panel.visible && chip.translation_y === 0 && !box.has_clip && !box.clip_to_allocation);
        const boxes = () => [quick, bell, inner, chip].map(rect);
        const start = boxes();
        const height = box.allocation.get_height();
        const overshoot = 6 * St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const arrivalRunning = () => overflow._arrivalItems.get(chip)?.arrival || focusView()?.frame;
        const overlayPosition = () => {
            const bounds = focusView()?.area?.get_transformed_extents();
            return bounds && [bounds.get_x(), bounds.get_y()];
        };
        await capture('01-before');
        focus.start();
        const samples = [{boxes: start}];
        const deadline = GLib.get_monotonic_time() + 4 * GLib.TIME_SPAN_SECOND;
        do {
            await paintFrame();
            const y = chip.translation_y;
            const frame = boxes();
            const view = focusView();
            const motion = view?.frame && {t: view.frame.t, from: view.frame.from, to: view.frame.to,
                opacity: view.area.opacity, position: overlayPosition()};
            samples.push({boxes: frame, y, motion});
            if (motion && frame[2][0] < start[2][0])
                await capture('02-opening');
            if (motion?.opacity > 0 && motion?.opacity < 255)
                await capture('03-fading-in');
            if (motion?.opacity === 255)
                await capture('04-on-motion');
        } while (arrivalRunning() && GLib.get_monotonic_time() < deadline);
        await capture('05-settled');
        const positions = samples.map(sample => sample.boxes[2][0]);
        const drop = samples.slice(1).map(sample => sample.y);
        const onFrames = samples.slice(1).map(sample => sample.motion).filter(Boolean);
        const settled = samples.at(-1).boxes;
        check('panel arrivals: the bell and Quick Settings stay put', samples.every(sample =>
            sample.boxes.slice(0, 2).every((box, i) => box.every((value, j) => value === start[i][j]))));
        check('panel arrivals: the inner neighbor moves left in at least three steps',
            new Set(positions).size >= 4 && positions.every((x, i) => !i || x <= positions[i - 1]), positions);
        const finalPosition = overlayPosition();
        check('panel arrivals: Focus plays off to on at its final place while the slot opens',
            !!samples[1].motion && positions[1] === positions[0] && onFrames[0].opacity === 0 &&
            new Set(onFrames.map(frame => frame.t)).size >= 3 && onFrames.every(frame =>
                frame.from === 'off' && frame.to === 'on' &&
                frame.position.every((coordinate, i) => coordinate === finalPosition[i])) &&
            onFrames.some(frame => frame.opacity > 0 && frame.opacity < 255) &&
            onFrames.some(frame => frame.opacity === 255) &&
            drop.every(y => y === 0) && !arrivalRunning() && !box.has_clip, {onFrames, drop});

        const watchPaint = (source, icon, item) => {
            const witness = new PanelLeavePaintWitness();
            witness.checkPaint = () => !source.visible && source.is_in_clone_paint() &&
                overflow._leaves.get(item)?.copy?.source === source;
            icon.add_effect(witness);
            return witness;
        };
        const neighbors = () => boxes().slice(0, 3);
        const edgeDirection = panel.get_text_direction() === Clutter.TextDirection.RTL ? -1 : 1;
        const shellLog = Gio.File.new_for_path(`${GLib.getenv('PROBE_OUT')}/shell.log`);
        const observeLeave = async (item, hide, label, source = null, phase = null, playsOff = false) => {
            const frames = [{boxes: neighbors()}];
            const bounds = source?.allocation;
            const startPosition = playsOff ? source.get_transformed_position() : null;
            const copyFor = leave => leave?.copy ?? leave?.motion?.area;
            const offset = shellLog.query_info('standard::size', Gio.FileQueryInfoFlags.NONE, null).get_size();
            const watch = {};
            global.stage.connectObject('after-paint', () => {
                const leave = overflow._leaves.get(item);
                const copy = copyFor(leave);
                const frame = {boxes: neighbors(), opacity: copy?.opacity, holding: leave?.motion?.holding};
                if (playsOff && copy) {
                    const {fade} = leave;
                    frame.position = copy.get_transformed_position();
                    frame.content = leave.current?.content;
                    frame.shrink = leave.content - frame.content;
                    if (fade) {
                        frame.fade = {duration: fade.duration, mode: fade.get_progress_mode(),
                            elapsed: fade.is_playing() ? fade.get_elapsed_time() : fade.duration};
                    }
                }
                frames.push(frame);
            }, watch);
            try {
                hide();
                await paintFrame();
                const leave = overflow._leaves.get(item);
                const copy = copyFor(leave);
                check(`${label}: gap is closing`, !!leave);
                let witness, repainted = false;
                if (playsOff && copy) {
                    witness = new PanelLeavePaintWitness();
                    witness.checkPaint = () => !source.visible && copy.opacity > 0;
                    copy.add_effect(witness);
                    copy.connect('repaint', () => { repainted = true; });
                }
                if (source) {
                    check(`${label}: copy is on the stage with no input or accessible action`,
                        !!copy && (playsOff ? copy instanceof St.DrawingArea : copy.source === source) &&
                        copy.mapped && !copy.reactive &&
                        copy.accessible_role === Atk.Role.REDUNDANT_OBJECT && copy.translation_y === 0);
                    check(`${label}: copy keeps the source's last size`, !!copy &&
                        copy.allocation.get_width() === Math.round(bounds.get_width()) &&
                        copy.allocation.get_height() === Math.round(bounds.get_height()));
                } else {
                    check(`${label}: no copy is created`, !!leave && !copy);
                }
                if (phase)
                    await capture(phase);
                check(`${label}: leave completes`, await poll(() => !overflow._leaves.has(item), 4000));
                await paintFrame();
                if (source) {
                    const opacities = frames.filter(frame => frame.opacity !== undefined).map(frame => frame.opacity);
                    check(`${label}: copy fades to zero and is removed`, !box.get_children().includes(copy) &&
                        !Main.layoutManager.uiGroup.get_children().includes(copy) &&
                        opacities[0] > 0 && opacities.at(-1) === 0 &&
                        opacities.every((opacity, i) => !i || opacity <= opacities[i - 1]), opacities);
                } else {
                    check(`${label}: only the gap animates`, frames.every(frame => frame.opacity === undefined));
                }
                if (playsOff) {
                    const held = frames.filter(frame => frame.holding);
                    check(`${label}: Focus off motion paints at full opacity while the gap holds`,
                        witness?.painted && repainted && held.length >= 2 && held.every(frame => frame.opacity === 255 &&
                            JSON.stringify(frame.boxes) === JSON.stringify(frames[0].boxes)), held);
                    const copies = frames.filter(frame => frame.position);
                    check(`${label}: the Focus copy stays centered in the closing slot`,
                        copies.some(frame => frame.shrink > 0 && frame.opacity > 0) &&
                        copies.every(({position: [x, y], shrink}) =>
                            Math.abs(x - (startPosition[0] - edgeDirection * Math.round(-shrink / 2))) < 0.5 &&
                            Math.abs(y - startPosition[1]) < 0.5), copies);
                    const fading = copies.filter(frame => frame.fade);
                    const fadeDuration = Math.floor(adjustAnimationTime(100));
                    check(`${label}: the Focus copy fades linearly over 100 ms while the slot closes`,
                        fading.some(frame => frame.opacity > 0 && frame.opacity < 255) &&
                        fading.some(frame => frame.opacity === 0 && frame.content > 0) &&
                        fading.every(({opacity, fade}) => fade.duration === fadeDuration &&
                            fade.mode === Clutter.AnimationMode.LINEAR &&
                            Math.abs(opacity - Math.round(255 * (1 - fade.elapsed / fade.duration))) <= 1), fading);
                }
            } finally {
                global.stage.disconnectObject(watch);
            }
            const input = shellLog.read(null);
            try {
                input.seek(offset, GLib.SeekType.SET, null);
                const output = Gio.MemoryOutputStream.new_resizable();
                output.splice(input, Gio.OutputStreamSpliceFlags.CLOSE_TARGET, null);
                const log = new TextDecoder().decode(output.steal_as_bytes().get_data());
                const warnings = shellErrorLines(log, /Can't update stage views/);
                check(`${label}: Shell updates stage views without allocation warnings`, !warnings.length, warnings);
            } finally {
                input.close(null);
            }
            const xs = frames.map(frame => edgeDirection * frame.boxes[2][0]);
            check(`${label}: the clock-side neighbor slides toward the edge in at least three steps`,
                new Set(xs).size >= 4 && xs.every((x, i) => !i || x >= xs[i - 1]), xs);
            check(`${label}: the bell and Quick Settings stay put`, frames.every(frame =>
                JSON.stringify(frame.boxes.slice(0, 2)) === JSON.stringify(frames[0].boxes.slice(0, 2))));
        };

        await observeLeave(chip, () => focus.finish(), 'panel leaving: unpinned Focus', focus._panel, '06-leaving', true);
        check('panel arrivals: Quick Settings stays open through the Focus arrival and leave', menu.isOpen);
        menu.close({animate: false});
        const closed = neighbors();
        await capture('07-closed');

        await setAnimations(false);
        focus.start();
        await paintFrame();
        const instant = boxes();
        check('panel arrivals: with animations off Focus has its final allocation in one frame',
            focus._panel.mapped && chip.translation_y === 0 && !box.has_clip &&
            JSON.stringify(instant) === JSON.stringify(settled), {instant, settled});

        focus.finish();
        await paintFrame();
        check('panel leaving: animations off closes the same gap in one frame',
            !overflow._leaves.has(chip) && JSON.stringify(neighbors()) === JSON.stringify(closed));

        await waitForAppReload();
        motion.set_string('reduced-motion', 'reduce');
        await poll(() => animation.reducedMotion === St.ReducedMotion.REDUCE);
        desktop.set_boolean('enable-animations', true);
        await poll(() => animation.enable_animations);
        await paintFrame();
        focus.start();
        await paintFrame();
        check('panel arrivals: with reduced motion Focus has its final allocation in one frame',
            animation.reducedMotion === St.ReducedMotion.REDUCE && focus._panel.mapped &&
            !arrivalRunning() && !box.has_clip && JSON.stringify(boxes()) === JSON.stringify(settled));
        focus.finish();
        await paintFrame();
        check('panel leaving: reduced motion closes the same gap in one frame',
            !overflow._leaves.has(chip) && JSON.stringify(neighbors()) === JSON.stringify(closed));
        await waitForAppReload();
        motion.set_string('reduced-motion', 'no-preference');

        let motionNotifies = 0;
        const notifyId = animation.connect('notify::reduced-motion', () => motionNotifies++);
        try {
            focus.start();
            await paintFrame();
            const arrivalStarted = !!arrivalRunning();
            dynamicColor._reloadRunningApps({gtk4Changed: true});
            const flipped = motion.get_string('reduced-motion') === 'reduce';
            const sampleAt = GLib.get_monotonic_time() + 100 * GLib.TIME_SPAN_MILLISECOND;
            let masked = true;
            let runningAfter100ms = null;
            const reloadFinished = await poll(() => {
                masked &&= animation.reducedMotion !== St.ReducedMotion.REDUCE && motionNotifies === 0;
                if (runningAfter100ms === null && GLib.get_monotonic_time() >= sampleAt)
                    runningAfter100ms = !!arrivalRunning();
                return !dynamicColor._appReload && runningAfter100ms !== null;
            }, 4000);
            const arrivalFinished = await poll(() => !arrivalRunning(), 4000);
            await paintFrame();
            const restored = motion.get_string('reduced-motion') === 'no-preference';
            check('panel arrivals: Focus arrival survives a dynamic color app reload',
                arrivalStarted && flipped && masked && runningAfter100ms && reloadFinished && arrivalFinished &&
                restored && motionNotifies === 0 && focus._panel.mapped && chip.translation_y === 0 && !box.has_clip,
                {arrivalStarted, flipped, masked, runningAfter100ms, reloadFinished, arrivalFinished, restored, motionNotifies});
        } finally {
            animation.disconnect(notifyId);
        }
        await setAnimations(false);
        focus.finish();
        await paintFrame();

        focus.start();
        await paintFrame();
        await setAnimations(true);
        focus.finish();
        check('panel leaving: Focus is partway through closing before restart', await poll(() => {
            const progress = overflow._leaves.get(chip)?.progress;
            return progress > 0.25 && progress < 0.8;
        }));
        const leaving = overflow._leaves.get(chip);
        const copy = leaving?.motion?.area;
        const closingSpan = leaving?.current?.span;
        focus.start();
        await paintFrame();
        const reopened = overflow._arrivalItems.get(chip)?.arrival?.start?.span;
        check('panel leaving: Focus restarts its on motion and opens from a partial gap',
            focus._panel.mapped && focusView()?.frame?.from === 'off' && focusView()?.frame?.to === 'on' &&
            chip.translation_y === 0 && !box.has_clip && !overflow._leaves.has(chip) &&
            !!copy && !box.get_children().includes(copy) && !Main.layoutManager.uiGroup.get_children().includes(copy) &&
            reopened === closingSpan && reopened > 0 && reopened < leaving.span);
        const restartSettled = await poll(() => !arrivalRunning(), 4000);
        await paintFrame();
        check('panel leaving: restarted Focus reaches the same open layout', restartSettled &&
            JSON.stringify(boxes()) === JSON.stringify(settled));

        await setAnimations(false);
        focus.finish();
        focusIcon.icon_name = 'starred-symbolic';
        await paintFrame();
        await setAnimations(true);
        focus.start();
        const fallbackDrop = [];
        const fallbackDeadline = GLib.get_monotonic_time() + 4 * GLib.TIME_SPAN_SECOND;
        do {
            await paintFrame();
            fallbackDrop.push(chip.translation_y);
        } while (arrivalRunning() && GLib.get_monotonic_time() < fallbackDeadline);
        check('panel arrivals: without the Focus tile motion the chip drops, overshoots and rests',
            fallbackDrop[0] === -height && Math.max(...fallbackDrop) > 0 && Math.max(...fallbackDrop) <= overshoot &&
            fallbackDrop.at(-1) === 0 && !box.has_clip, fallbackDrop);
        focusWitness = watchPaint(focus._panel, focusIcon, chip);
        await observeLeave(chip, () => focus.finish(), 'panel leaving: Focus without tile motion', focus._panel);
        check('panel leaving: the hidden Focus button paints its icon through the clone', focusWitness.painted);

        await setAnimations(false);
        focus.finish();
        dummy = new PanelMenu.Button(0.5, 'Panel leaving fixture', true);
        const icon = new St.Icon({icon_name: 'starred-symbolic', style_class: 'system-status-icon'});
        dummy.add_child(icon);
        panel.addToStatusArea(`${ext.uuid}-leaving-probe`, dummy, box.get_children().indexOf(chip) + 1, 'right');
        const dummyItem = dummy.container;
        const witness = watchPaint(dummyItem, icon, dummyItem);
        await paintFrame();
        const dummyOpen = neighbors();
        await setAnimations(true);
        await observeLeave(dummyItem, () => dummyItem.hide(), 'panel leaving: directly hidden indicator', dummyItem);
        check('panel leaving: a visible icon paints through a clone of its hidden container', witness.painted);

        await setAnimations(false);
        dummyItem.show();
        await paintFrame();
        check('panel leaving: dummy uses the same open allocation before destroy',
            JSON.stringify(neighbors()) === JSON.stringify(dummyOpen));
        await setAnimations(true);
        await observeLeave(dummyItem, () => {
            dummy.destroy();
            dummy = null;
        }, 'panel leaving: directly destroyed indicator');

        fractionalBase = Math.fround(0.1);
        chip.translation_y = fractionalBase;
        focus.start();
        await paintFrame();
        check('panel arrivals: disable fixture has a running drop and clip', chip.translation_y < 0 && box.has_clip);
        settings.set_boolean('panel-overflow-enabled', false);
        check('panel arrivals: disabling overflow restores fractional translation and clears the clip', await poll(() =>
            !runtime._features.has('panel-overflow') && chip.translation_y === fractionalBase && !box.has_clip));
        await paintFrame();
        check('panel arrivals: disabled timelines leave Focus at rest', chip.translation_y === fractionalBase && !box.has_clip);
    } finally {
        menu.close({animate: false});
        if (focusWitness)
            focusIcon.remove_effect(focusWitness);
        focusIcon.gicon = originalIcon;
        dummy?.destroy();
        fixture?.destroy();
        focus.finish();
        const translation = overflow._arrivalItems.get(chip)?.arrival?.translation ?? fractionalBase;
        if (fractionalBase !== undefined && chip.translation_y === translation)
            chip.translation_y = originalTranslation;
        // A stalled reload must not skip the restores below.
        await waitForAppReload().catch(e =>
            check('panel arrivals: dynamic color app reload settles before cleanup', false, e.message));
        keys.forEach(([store, key], i) => store.set_value(key, saved[i]));
        focus.model.resume(settings.get_int64('focus-end-time'), settings.get_int('focus-duration'), {
            ...focus._cycleOptions(), phase: settings.get_string('focus-phase'),
            round: settings.get_int('focus-round'), phaseDuration: settings.get_int('focus-phase-duration'),
        });
        focus._tick();
        await runtime.featureReady('panel-overflow');
        await paintFrame();
    }
}
