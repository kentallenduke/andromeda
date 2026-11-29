import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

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
    const bell = (await runtime.featureReady('notifications'))._panel.container;
    const panel = Main.panel;
    const box = panel._rightBox;
    const quick = panel.statusArea.quickSettings.container;
    const chip = focus._panel.container;
    const originalTranslation = chip.translation_y;
    const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const motion = new Gio.Settings({schema_id: 'org.gnome.desktop.a11y.interface'});
    const notifications = new Gio.Settings({schema_id: 'org.gnome.desktop.notifications'});
    const animation = St.Settings.get();
    const keys = [[desktop, 'enable-animations'], [motion, 'reduced-motion'], [notifications, 'show-banners'],
        ...['focus-duration', 'focus-dnd', 'focus-pinned', 'focus-used', 'focus-end-time', 'focus-dnd-owned',
            'focus-phase', 'focus-round', 'focus-phase-duration', 'panel-overflow-enabled'].map(key => [settings, key])];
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
        await paintFrame();
        check('panel arrivals: Focus starts unpinned and the bar is unclipped',
            !focus._panel.visible && chip.translation_y === 0 && !box.has_clip && !box.clip_to_allocation);
        const boxes = () => [quick, bell, inner, chip].map(rect);
        const start = boxes();
        const height = box.allocation.get_height();
        const overshoot = 6 * St.ThemeContext.get_for_stage(global.stage).scale_factor;
        await capture('01-before');
        focus.start();
        const samples = [{boxes: start, y: 0}];
        const deadline = GLib.get_monotonic_time() + 4 * GLib.TIME_SPAN_SECOND;
        do {
            await paintFrame();
            const y = chip.translation_y;
            const frame = boxes();
            samples.push({boxes: frame, y});
            if (y === -height && frame[2][0] < start[2][0])
                await capture('02-opening');
            if (y > -height && y < 0)
                await capture('03-falling');
            if (y > 0)
                await capture('04-rebound');
        } while ((chip.translation_y !== 0 || box.has_clip) && GLib.get_monotonic_time() < deadline);
        await capture('05-settled');
        const positions = samples.map(sample => sample.boxes[2][0]);
        const drop = samples.slice(1).map(sample => sample.y);
        const settled = samples.at(-1).boxes;
        check('panel arrivals: the bell and Quick Settings stay put', samples.every(sample =>
            sample.boxes.slice(0, 2).every((box, i) => box.every((value, j) => value === start[i][j]))));
        check('panel arrivals: the inner neighbor moves left in at least three steps',
            new Set(positions).size >= 4 && positions.every((x, i) => !i || x <= positions[i - 1]), positions);
        check('panel arrivals: Focus drops from above the bar, overshoots and rests',
            drop[0] === -height && Math.max(...drop) > 0 && Math.max(...drop) <= overshoot &&
            drop.at(-1) === 0 && !box.has_clip, drop);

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
        const observeLeave = async (item, hide, label, source = null, phase = null) => {
            const frames = [{boxes: neighbors()}];
            const bounds = source?.allocation;
            const offset = shellLog.query_info('standard::size', Gio.FileQueryInfoFlags.NONE, null).get_size();
            const watch = {};
            global.stage.connectObject('after-paint', () => {
                const leave = overflow._leaves.get(item);
                frames.push({boxes: neighbors(), opacity: leave?.copy?.opacity});
            }, watch);
            try {
                hide();
                await paintFrame();
                const leave = overflow._leaves.get(item);
                const copy = leave?.copy;
                check(`${label}: gap is closing`, !!leave);
                if (source) {
                    check(`${label}: copy is on the stage with no input or accessible action`,
                        copy?.source === source && copy.mapped && !copy.reactive &&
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
                        opacities[0] > 0 && opacities.at(-1) === 0 &&
                        opacities.every((opacity, i) => !i || opacity <= opacities[i - 1]), opacities);
                } else {
                    check(`${label}: only the gap animates`, frames.every(frame => frame.opacity === undefined));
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

        const focusIcon = focus._panel.get_first_child().get_last_child();
        focusWitness = watchPaint(focus._panel, focusIcon, chip);
        await observeLeave(chip, () => focus.finish(), 'panel leaving: unpinned Focus', focus._panel, '06-leaving');
        check('panel leaving: the hidden Focus button paints its icon through the copy', focusWitness.painted);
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

        focus.start();
        await paintFrame();
        await setAnimations(true);
        focus.finish();
        check('panel leaving: Focus is partway through closing before restart', await poll(() => {
            const progress = overflow._leaves.get(chip)?.progress;
            return progress > 0.25 && progress < 0.8;
        }));
        const leaving = overflow._leaves.get(chip);
        const copy = leaving?.copy;
        const closingSpan = leaving?.current?.span;
        focus.start();
        await paintFrame();
        const reopened = overflow._arrivalItems.get(chip)?.arrival?.start?.span;
        check('panel leaving: Focus restarts its drop and opens from a partial gap',
            focus._panel.mapped && chip.translation_y < 0 && box.has_clip && !overflow._leaves.has(chip) &&
            !!copy && !box.get_children().includes(copy) && reopened === closingSpan && reopened > 0 && reopened < leaving.span);
        const restartSettled = await poll(() => !box.has_clip, 4000);
        await paintFrame();
        check('panel leaving: restarted Focus reaches the same open layout', restartSettled &&
            JSON.stringify(boxes()) === JSON.stringify(settled));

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
        if (focusWitness)
            focus._panel.get_first_child().get_last_child().remove_effect(focusWitness);
        dummy?.destroy();
        fixture?.destroy();
        focus.finish();
        const translation = overflow._arrivalItems.get(chip)?.arrival?.translation ?? fractionalBase;
        if (fractionalBase !== undefined && chip.translation_y === translation)
            chip.translation_y = originalTranslation;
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
