import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import {SystemIndicator} from 'resource:///org/gnome/shell/ui/quickSettings.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {
    allocatedBounds,
    featureReady,
    mode,
    motionPreferenceSettled,
    paintFrame,
    poll,
    probeScale,
    shellErrorsSince,
    shellLogOffset,
    shot,
    stageViewWarningsSince,
} from '../common.js';

async function statusIconArrival(ext, check) {
    const offset = shellLogOffset();
    const requested = Number(GLib.getenv('PROBE_SCALE') || 1);
    const layoutMode = Number.isInteger(requested) && requested > 1 ? 2 : null;
    const settings = ext.stateObj._settings;
    const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const motion = new Gio.Settings({schema_id: 'org.gnome.desktop.a11y.interface'});
    const keys = [[settings, 'status-icons-enabled'], [settings, 'panel-overflow-enabled'],
        [desktop, 'enable-animations'], [motion, 'reduced-motion']];
    const saved = keys.map(([store, key]) => store.get_value(key));
    const animation = St.Settings.get();
    const setAnimations = async enabled => {
        desktop.set_boolean('enable-animations', enabled);
        check(`status icon arrival: animations ${enabled ? 'on' : 'off'}`, await poll(() =>
            animation.enable_animations === enabled && animation.reducedMotion !== St.ReducedMotion.REDUCE));
    };
    let panelPath = '';
    for (let actor = Main.panel; actor; actor = actor.get_parent())
        panelPath = `/${actor.name || actor.constructor.name}${panelPath}`;
    const panelStageWarnings = since => since === null ? [] : stageViewWarningsSince(since, (paths, line) =>
        paths.some(path => (path === panelPath || path.startsWith(`${panelPath}/`)) &&
            (!line.includes('actor unnamed [ClutterActor]') || path.endsWith('/Clutter_Actor'))));
    let arrivalLogOffset = null, arrivalStageWarnings = null;
    let group, crossGroup, nestedGroup, emptyGroup, restoreScale;
    try {
        if (requested !== 1)
            restoreScale = await probeScale(check, requested, false, layoutMode);
        settings.set_boolean('status-icons-enabled', true);
        settings.set_boolean('panel-overflow-enabled', true);
        await featureReady(ext);
        await motionPreferenceSettled(ext);
        const feature = await featureReady(ext, 'status-icons');
        const bell = (await featureReady(ext, 'notifications'))._panel.container;
        const panel = Main.panel;
        const qs = panel.statusArea.quickSettings;
        const row = qs._indicators;
        check('status icon arrival: status row is ready', await poll(() =>
            feature._arrivalsReady && feature._rsvg && !Main.layoutManager._startingUp &&
            row.mapped && qs._system && bell.mapped, 5000));
        const monitorScale = global.display.get_monitor_scale(Main.layoutManager.primaryIndex);
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        check('status icon arrival: requested display scale active', Math.abs(monitorScale - requested) < 0.01 &&
            (!layoutMode || scale === requested), {requested, scale, monitorScale});
        const rtl = row.get_text_direction() === Clutter.TextDirection.RTL;
        const away = rtl ? 1 : -1;
        const onePixel = 1.001 / monitorScale;
        const rowLayout = feature._arrivalLayouts.get(row);
        check('status icon arrival: row uses its arrival layout', rowLayout?.layout === row.layout_manager);

        motion.set_string('reduced-motion', 'no-preference');
        await setAnimations(false);
        const icon = name => new St.Icon({icon_name: name, style_class: 'system-status-icon'});
        const clock = icon('network-wired-symbolic');
        const dummy = icon('bluetooth-active-symbolic');
        const other = new St.Label({text: '98', visible: false});
        const normalOpacity = dummy.opacity;
        group = new SystemIndicator();
        group.add_child(clock);
        group.add_child(dummy);
        group.add_child(other);
        group.show();
        const originalGroupLayout = group.layout_manager;
        qs.addExternalIndicator(group);
        await paintFrame();
        await paintFrame();
        const power = qs._system._indicator.mapped ? qs._system._indicator : ext.stateObj._features.get('battery')?._icon;
        check('status icon arrival: fixtures and power icon mapped', await poll(() =>
            dummy.mapped && dummy.has_allocation() && clock.mapped && power?.mapped));
        // Scale and setting changes before this reload every St.Icon texture at fractional scales and log
        // stage-view warnings on master too; only the arrivals' own window counts.
        arrivalLogOffset = shellLogOffset();
        const natural = dummy.get_preferred_width(-1)[1] - dummy.margin_left - dummy.margin_right;

        const rect = actor => {
            const {x1, y1, x2, y2} = actor.allocation;
            return [x1, y1, x2, y2];
        };
        const paintedX = (actor, edge = false) => {
            let x = edge && !rtl ? actor.allocation.x2 : actor.allocation.x1;
            for (let parent = actor.get_parent(); parent; parent = parent.get_parent())
                x += parent.allocation.x1 + parent.translation_x;
            return x + actor.translation_x;
        };
        const descendants = actor => [actor, ...actor.get_children().flatMap(descendants)];
        const isLeaf = actor => actor instanceof St.Icon || actor instanceof St.Label || actor._andromedaCreateStatusMirror;
        const snapshot = () => ({
            quick: rect(qs.container), width: qs.container.allocation.get_width(), edge: paintedX(qs.container, true),
            clock: paintedX(clock), bell: paintedX(bell), power: paintedX(power),
            dummyX: paintedX(dummy), dummyWidth: dummy.allocation.get_width(), opacity: dummy.opacity,
            leaves: descendants(row).filter(actor => actor.mapped && isLeaf(actor)).map(actor =>
                ({actor, rect: rect(actor), x: paintedX(actor), style: actor.style})),
        });
        const equalLayout = (a, b) => a.quick.every((value, i) => value === b.quick[i]) &&
            a.leaves.length === b.leaves.length && a.leaves.every(({actor, rect: bounds, x, style}, i) =>
                actor === b.leaves[i].actor && x === b.leaves[i].x && style === b.leaves[i].style &&
                bounds.every((value, j) => value === b.leaves[i].rect[j]));
        const geometry = () => new Map([qs.container, bell, ...descendants(row)]
            .filter(actor => actor.mapped && (actor === qs.container || actor === bell || actor === row || isLeaf(actor)))
            .map(actor => [actor, [paintedX(actor), actor.allocation.get_width(),
                actor.allocation.y1, actor.allocation.get_height()]]));
        const heldGeometry = (previous, current) => current && [...previous].every(([actor, bounds]) =>
            bounds.every((value, i) => current.get(actor)?.[i] === value));
        const firstPaint = async (change, read) => {
            let frame, sampled = false;
            const id = global.stage.connect('after-paint', () => {
                if (!sampled) {
                    sampled = true;
                    frame = read();
                }
            });
            try {
                change();
                await paintFrame();
            } finally {
                global.stage.disconnect(id);
            }
            return frame;
        };
        const capture = async phase => {
            if (mode === 'shots')
                await shot(`status-icon-arrival-${phase}`, panel, 0);
        };

        dummy.hide();
        await setAnimations(true);
        await paintFrame();
        // The hide may run a spec 98 leave; the baseline is the settled row.
        await poll(() => !feature._arrivals.size && !feature._leaves.size);
        await paintFrame();
        await paintFrame();
        const before = snapshot();
        await capture('01-before');
        const frames = [];
        const paintId = global.stage.connect('after-paint', () => {
            if (dummy.mapped)
                frames.push(snapshot());
        });
        try {
            dummy.show();
            await paintFrame();
            await capture('02-start');
            if (mode === 'shots') {
                await poll(() => frames.at(-1)?.opacity > 0, 1000);
                await capture('03-fade');
            }
            check('status icon arrival: timeline finishes', await poll(() => !feature._arrivals.has(dummy), 4000));
            await paintFrame();
        } finally {
            global.stage.disconnect(paintId);
        }
        await capture('04-settled');
        const first = frames[0];
        const final = frames.at(-1);
        check('status icon arrival: first frame matches the collapsed width and previous positions',
            first?.width === before.width && Math.abs(first.bell - before.bell) <= onePixel &&
            before.leaves.every(({actor, x}) =>
                Math.abs(first.leaves.find(leaf => leaf.actor === actor)?.x - x) <= onePixel),
        {before: before.width, first: first?.width});
        check('status icon arrival: power icon and pill edge stay fixed',
            frames.every(frame => frame.power === before.power && frame.edge === before.edge));
        for (const key of ['clock', 'bell']) {
            const positions = [before, ...frames].map(frame => frame[key] * away);
            check(`status icon arrival: ${key} slides away in at least three steps`,
                new Set(positions).size >= 4 && positions.every((x, i) => !i || x >= positions[i - 1]), positions);
        }
        const opacity = frames.map(frame => frame.opacity);
        check('status icon arrival: opacity waits, then rises to 255',
            opacity[0] === 0 && opacity[1] === 0 && opacity.some(value => value > 0 && value < 255) &&
            opacity.at(-1) === 255 && opacity.every((value, i) => !i || value >= opacity[i - 1]), opacity);
        check('status icon arrival: dummy remains full width at its final position',
            frames.every(frame => frame.dummyWidth === natural && frame.dummyX === final.dummyX),
            {natural, widths: frames.map(frame => frame.dummyWidth), xs: frames.map(frame => frame.dummyX)});
        check('status icon arrival: leaf styles stay constant from the first frame',
            frames.every(frame => frame.leaves.length === first.leaves.length &&
                frame.leaves.every(({actor, style}, i) => actor === first.leaves[i].actor && style === first.leaves[i].style)));

        await setAnimations(false);
        dummy.hide();
        await paintFrame();
        dummy.show();
        await paintFrame();
        check('status icon arrival: animations off reaches the same layout in one frame',
            !feature._arrivals.has(dummy) && dummy.opacity === normalOpacity && equalLayout(snapshot(), final));

        const finish = () => poll(() => !feature._arrivals.size && !feature._leaves.size);
        const uiGroup = Main.layoutManager.uiGroup;
        const leaveCopy = unit => feature._leaves.get(unit)?.copies.keys().next().value;
        await setAnimations(true);
        await paintFrame();
        const beforeLeave = snapshot();
        const beforeLeaveGeometry = geometry();
        beforeLeaveGeometry.delete(dummy);
        const leaveFrames = [];
        const leaveOpacities = [];
        const copyBounds = [];
        let copy;
        const leavePaint = global.stage.connect('after-paint', () => {
            if (dummy.visible)
                return;
            leaveFrames.push(snapshot());
            const current = leaveCopy(dummy);
            if (!current?.mapped || current.get_parent() !== uiGroup)
                return;
            copyBounds.push([paintedX(current), ...rect(current)]);
            if (!copy) {
                copy = current;
                leaveOpacities.push(copy.opacity);
                copy.connect('notify::opacity', () => leaveOpacities.push(copy.opacity));
            }
        });
        try {
            const firstLeave = await firstPaint(() => dummy.hide(), geometry);
            check('status icon leave: frame 0 holds the surviving leaves, row, pill and bell',
                heldGeometry(beforeLeaveGeometry, firstLeave));
            if (mode === 'shots')
                await capture('05-leave');
            check('status icon leave: the closing slot finishes', await finish());
            await paintFrame();
        } finally {
            global.stage.disconnect(leavePaint);
        }
        check('status icon leave: power icon and pill edge stay fixed',
            leaveFrames.every(frame => frame.power === beforeLeave.power && frame.edge === beforeLeave.edge));
        for (const key of ['clock', 'bell']) {
            const positions = [beforeLeave, ...leaveFrames].map(frame => frame[key] * away);
            check(`status icon leave: ${key} slides toward the edge in at least three steps`,
                new Set(positions).size >= 4 && positions.every((x, i) => !i || x <= positions[i - 1]), positions);
        }
        check('status icon leave: the hidden leaf copy fades to zero at its last position and is removed',
            copy && !uiGroup.get_children().includes(copy) && copyBounds.length > 1 &&
            copyBounds[0][0] === Math.round(beforeLeave.dummyX) &&
            copyBounds.every(bounds => bounds.every((value, i) => value === copyBounds[0][i])) &&
            leaveOpacities[0] === normalOpacity && leaveOpacities.at(-1) === 0 &&
            leaveOpacities.some(value => value > 0 && value < normalOpacity) &&
            leaveOpacities.every((value, i) => !i || value <= leaveOpacities[i - 1]), leaveOpacities);
        const settledLeave = snapshot();
        await setAnimations(false);
        dummy.show();
        await paintFrame();
        dummy.hide();
        await paintFrame();
        const staticLeave = snapshot();
        check('status icon leave: animations off reaches the same layout in one frame',
            !feature._leaves.size && equalLayout(staticLeave, settledLeave) && staticLeave.bell === settledLeave.bell);
        await setAnimations(true);
        await paintFrame();

        const start = async (unit = dummy) => {
            const container = unit.get_parent();
            unit.show();
            await paintFrame();
            check('status icon arrival: interruption starts with a deficit',
                feature._arrivals.has(unit) && container.layout_manager._arrivalDeficit > 0 && unit.opacity === 0);
        };
        const translationsReset = () => descendants(row).every(actor => actor.translation_x === 0);
        const groupLayout = group.layout_manager;
        const hideFixtures = async () => {
            dummy.hide();
            other.hide();
            await paintFrame();
            check('status icon leave: fixtures settle after hiding', await finish());
            await paintFrame();
        };
        const batchBefore = geometry();
        const batchFrames = [];
        const batchId = global.stage.connect('after-paint', () => {
            if (dummy.mapped && other.mapped)
                batchFrames.push([paintedX(dummy), paintedX(other), dummy.translation_x, other.translation_x]);
        });
        try {
            const batchStart = await firstPaint(() => { dummy.show(); other.show(); }, geometry);
            check('status icon arrival: same-batch first frame holds all existing geometry',
                heldGeometry(batchBefore, batchStart));
            check('status icon arrival: both same-batch clocks finish', await finish());
            await paintFrame();
        } finally {
            global.stage.disconnect(batchId);
        }
        const settledBatch = batchFrames.at(-1);
        check('status icon arrival: both new leaves stay at their final positions without translations',
            batchFrames.length >= 2 && batchFrames.every(([a, b, at, bt]) =>
                a === settledBatch[0] && b === settledBatch[1] && at === 0 && bt === 0), batchFrames);
        await hideFixtures();

        const withPartialSlot = async (records, unit, change, label, partial, interrupt) => {
            let record;
            try {
                await firstPaint(change, () => {
                    const current = records.get(unit);
                    if (current?.timeline?.is_playing()) {
                        record = current;
                        record.timeline.pause();
                    }
                });
                // Pause on the first paint so a dropped frame cannot skip the test's interruption point.
                // Clutter's advance sets the playhead without delivering the frame to the animation.
                const sampled = record && await firstPaint(() => {
                    const {timeline} = record;
                    const elapsed = Math.round(timeline.get_duration() * 0.4);
                    timeline.advance(elapsed);
                    timeline.emit('new-frame', elapsed);
                }, () => records.get(unit) === record && partial(record));
                check(label, Boolean(sampled), {elapsed: record?.elapsed, size: record?.size});
                if (sampled)
                    await interrupt(record);
            } finally {
                if (record && records.get(unit) === record)
                    record.timeline.start();
            }
        };
        const withPartialArrival = (unit, interrupt) => withPartialSlot(feature._arrivals, unit, () => unit.show(),
            'status icon arrival: a running clock has opened part of its slot', arrival => {
                const slot = arrival.container.layout_manager._arrivalSlots.get(unit)?.slot;
                return slot > 0 && slot < arrival.size && unit.opacity > 0 && unit.opacity < arrival.opacity;
            }, interrupt);
        const interruptFrame = async (unit, change, read) => {
            const previous = {geometry: geometry(), opacity: unit.opacity};
            return {previous, frame: await firstPaint(change, read)};
        };
        await withPartialArrival(dummy, async () => {
            const {previous, frame} = await interruptFrame(dummy, () => dummy.hide(), () => ({
                geometry: geometry(), leave: feature._leaves.get(dummy), copyOpacity: leaveCopy(dummy)?.opacity,
            }));
            previous.geometry.delete(dummy);
            check('status icon leave: hiding mid-arrival preserves displayed space and opacity',
                frame.leave && !feature._arrivals.has(dummy) && dummy.opacity === normalOpacity &&
                heldGeometry(previous.geometry, frame.geometry) && frame.copyOpacity === previous.opacity);
        });
        dummy.hide();
        check('status icon leave: the interrupted arrival closes', await finish());
        await paintFrame();

        dummy.show();
        await paintFrame();
        check('status icon leave: the re-show fixture arrives', await finish());
        await paintFrame();
        await withPartialSlot(feature._leaves, dummy, () => dummy.hide(),
            'status icon leave: some space has closed and the copy is still present', leave => {
                const surplus = -leave.container.layout_manager._arrivalDeficit;
                return surplus > 0 && surplus < leave.size && leave.copies.size === 1;
            }, async () => {
                const closingCopy = leaveCopy(dummy);
                const {previous, frame} = await interruptFrame(dummy, () => dummy.show(), () => ({
                    geometry: geometry(), arrival: feature._arrivals.get(dummy), opacity: dummy.opacity,
                }));
                check('status icon leave: re-show reopens from the current gap and removes the copy',
                    frame.arrival && frame.opacity === 0 && !feature._leaves.has(dummy) &&
                    !uiGroup.get_children().includes(closingCopy) && heldGeometry(previous.geometry, frame.geometry));
            });
        check('status icon leave: the re-show settles', await finish());
        await hideFixtures();

        for (const action of ['remove', 'destroy', 'hide then destroy']) {
            const leaf = icon('network-vpn-symbolic');
            group.add_child(leaf);
            await paintFrame();
            check(`status icon leave: ${action} fixture arrives`, await finish());
            await paintFrame();
            const startLeave = await firstPaint(() => {
                if (action === 'remove')
                    group.remove_child(leaf);
                else if (action === 'destroy')
                    leaf.destroy();
                else
                    leaf.hide();
            }, () => {
                const leave = feature._leaves.get(leaf);
                leave?.timeline.pause();
                return {leave, copy: leaveCopy(leaf)};
            });
            const hiddenThenDestroyed = action === 'hide then destroy';
            check(`status icon leave: ${action} starts a closing gap with the expected copy`,
                startLeave.leave?.size > 0 && Boolean(startLeave.copy) === hiddenThenDestroyed);
            if (action !== 'destroy')
                leaf.destroy();
            if (hiddenThenDestroyed) {
                check('status icon leave: destroying a hidden leaf removes its copy immediately',
                    startLeave.copy && !uiGroup.get_children().includes(startLeave.copy) &&
                    feature._leaves.get(leaf) === startLeave.leave);
            }
            startLeave.leave?.timeline.start();
            check(`status icon leave: ${action} slot closes`, await finish());
            await paintFrame();
        }

        const overlap = async label => {
            await withPartialArrival(dummy, async old => {
                const {size, timeline} = old;
                const {previous, frame} = await interruptFrame(dummy, () => other.show(), () => ({
                    geometry: geometry(), old: feature._arrivals.get(dummy), next: feature._arrivals.get(other),
                    opacity: dummy.opacity, size: feature._arrivals.get(dummy)?.size,
                }));
                check(`status icon arrival: ${label} holds leaf, row, pill and bell geometry on the first frame`,
                    heldGeometry(previous.geometry, frame.geometry));
                check(`status icon arrival: ${label} keeps the running slot, alpha and clock`,
                    !!frame.next && frame.old === old && old.timeline === timeline &&
                    frame.size === size && frame.opacity === previous.opacity &&
                    dummy.translation_x === 0 && other.translation_x === 0);
            });
            check(`status icon arrival: ${label} settles`, await finish());
            await hideFixtures();
        };
        group.set_child_below_sibling(other, dummy);
        await overlap('new clock-side sibling');
        group.set_child_above_sibling(other, dummy);
        await overlap('new screen-edge sibling');

        crossGroup = new SystemIndicator();
        const crossLeaf = new St.Label({text: 'Cross'});
        crossGroup.add_child(crossLeaf);
        crossGroup.show();
        qs.addExternalIndicator(crossGroup);
        if (rtl) {
            row.set_child_below_sibling(crossGroup, group);
            group.set_child_above_sibling(clock, dummy);
            group.set_child_below_sibling(other, dummy);
        } else {
            row.set_child_above_sibling(crossGroup, group);
        }
        await paintFrame();
        check('status icon arrival: cross-container fixture settles', await finish());
        await paintFrame();
        await overlap('new sibling with a cross-container gap');
        crossGroup.destroy();
        crossGroup = null;
        await paintFrame();
        check('status icon leave: the cross-container fixture closes', await finish());

        const text = other.text;
        await withPartialArrival(other, async resized => {
            const resizeClock = resized.timeline;
            const resize = await firstPaint(() => { other.text += '00'; }, () => feature._arrivals.get(other));
            check('status icon arrival: a resize keeps the same record and timeline',
                resize === resized && resize.timeline === resizeClock);
        });
        check('status icon arrival: the resized arrival finishes', await finish());
        await paintFrame();
        const resizedLayout = snapshot();
        await setAnimations(false);
        other.hide();
        await paintFrame();
        other.show();
        await paintFrame();
        check('status icon arrival: a resize settles to the static layout', equalLayout(snapshot(), resizedLayout));
        await hideFixtures();
        other.text = text;
        await setAnimations(true);
        await paintFrame();

        nestedGroup = new SystemIndicator();
        nestedGroup.hide();
        const joining = new St.Label({text: 'VPN', visible: false});
        nestedGroup.add_child(joining);
        nestedGroup.add_child(new St.Label({text: 'Phone'}));
        qs.addExternalIndicator(nestedGroup);
        await paintFrame();
        const nestedFrames = [];
        const nestedId = global.stage.connect('after-paint', () => {
            if (joining.mapped)
                nestedFrames.push({x: paintedX(joining), opacity: joining.opacity});
        });
        try {
            await withPartialArrival(nestedGroup, async outer => {
                const inner = await firstPaint(() => joining.show(), () => feature._arrivals.get(joining));
                check('status icon arrival: a clock-side leaf starts inside an arriving group',
                    inner?.container === nestedGroup && feature._arrivals.get(nestedGroup) === outer);
            });
            check('status icon arrival: the group and its new leaf finish', await finish());
            await paintFrame();
        } finally {
            global.stage.disconnect(nestedId);
        }
        check('status icon arrival: the leaf joining the arriving group keeps one painted x while fading',
            nestedFrames.some(({opacity}) => opacity > 0 && opacity < 255) &&
            nestedFrames.every(({x}) => x === nestedFrames[0].x), nestedFrames);
        nestedGroup.destroy();
        nestedGroup = null;
        await paintFrame();
        check('status icon leave: the nested fixture closes', await finish());

        emptyGroup = new SystemIndicator();
        emptyGroup.set_style('padding: 0 9px;');
        emptyGroup.show();
        qs.addExternalIndicator(emptyGroup);
        // Put the fixture last in physical order so the insertion only changes its own width.
        if (rtl)
            row.set_child_below_sibling(emptyGroup, null);
        else
            row.set_child_above_sibling(emptyGroup, null);
        await paintFrame();
        check('status icon arrival: the empty group is visible and padded',
            emptyGroup.mapped && emptyGroup.allocation.get_width() > 0);
        const pillWidth = qs.container.allocation.get_width();
        const firstLeaf = icon('network-wired-symbolic');
        const emptyStart = await firstPaint(() => emptyGroup.add_child(firstLeaf), () => ({
            width: qs.container.allocation.get_width(), arrival: feature._arrivals.get(firstLeaf),
            opacity: firstLeaf.opacity,
        }));
        check('status icon arrival: the first leaf in a visible padded group holds the pill width on frame 0',
            emptyStart.arrival?.container === emptyGroup && emptyStart.width === pillWidth && emptyStart.opacity === 0);
        check('status icon arrival: the first leaf in the padded group finishes', await finish());
        emptyGroup.destroy();
        emptyGroup = null;
        await paintFrame();
        check('status icon leave: the padded fixture closes', await finish());

        for (const [label, interrupt] of [
            ['hide and show', () => { dummy.hide(); dummy.show(); }],
            ['detach and reinsert', () => {
                const index = group.get_children().indexOf(dummy);
                group.remove_child(dummy);
                group.insert_child_at_index(dummy, index);
            }],
        ]) {
            await withPartialArrival(dummy, async old => {
                const timeline = old.timeline;
                const {previous, frame: restart} = await interruptFrame(dummy, interrupt, () => ({
                    geometry: geometry(), opacity: dummy.opacity,
                    arrival: feature._arrivals.get(dummy), elapsed: feature._arrivals.get(dummy)?.elapsed,
                }));
                check(`status icon arrival: same-turn ${label} gets a fresh clock and zero opacity`,
                    restart.arrival && restart.arrival !== old && restart.arrival.timeline !== timeline &&
                    restart.elapsed === 0 && restart.opacity === 0);
                check(`status icon arrival: same-turn ${label} holds the previous geometry`,
                    heldGeometry(previous.geometry, restart.geometry));
            });
            await hideFixtures();
        }

        groupLayout.homogeneous = true;
        await paintFrame();
        dummy.show();
        await paintFrame();
        check('status icon arrival: a homogeneous parent snaps',
            !feature._arrivals.has(dummy) && groupLayout._arrivalDeficit === 0 && dummy.opacity === normalOpacity);
        groupLayout.homogeneous = false;
        await hideFixtures();

        const menu = qs.menu;
        const arrowAlignment = menu._arrowAlignment;
        try {
            // Keep BoxPointer away from the work-area clamp, which can mask a moving anchor.
            menu._arrowAlignment = 1;
            await withPartialArrival(dummy, async inFlight => {
                const menuState = () => ({open: menu.isOpen, arrival: feature._arrivals.get(dummy)});
                const opened = await firstPaint(() => menu.open(), menuState);
                check('status icon arrival: opening Quick Settings preserves the running arrival',
                    opened.open && opened.arrival === inFlight);
                const closed = await firstPaint(() => menu.close({animate: false}), menuState);
                check('status icon arrival: closing Quick Settings preserves the running arrival',
                    !closed.open && closed.arrival === inFlight);
            });
            await hideFixtures();

            menu.open({animate: false});
            await paintFrame();
            await paintFrame();
            const menuBounds = () => {
                const {x, y, width, height} = allocatedBounds(menu._boxPointer);
                return [x, y, width, height];
            };
            const bounds = menuBounds();
            check('status icon arrival: Quick Settings is open at its full size',
                menu.isOpen && menu._boxPointer.mapped && bounds[2] > 0 && bounds[3] > 0);
            for (const arriving of [true, false]) {
                const label = arriving ? 'arrival' : 'leave';
                const openFrames = [];
                const sample = () => openFrames.push({width: qs.container.allocation.get_width(),
                    opacity: arriving ? dummy.opacity : leaveCopy(dummy)?.opacity, bounds: menuBounds()});
                sample();
                const id = global.stage.connect('after-paint', sample);
                try {
                    dummy.visible = arriving;
                    await paintFrame();
                    check(`status icon ${label}: finishes with Quick Settings open`, await finish());
                    await paintFrame();
                } finally {
                    global.stage.disconnect(id);
                }
                const widths = openFrames.map(frame => frame.width);
                check(`status icon ${label}: the pill width and icon opacity animate with Quick Settings open`,
                    menu.isOpen && new Set(widths).size >= 4 &&
                    (arriving ? widths.at(-1) > widths[0] : widths.at(-1) < widths[0]) &&
                    openFrames.some(({opacity}) => opacity > 0 && opacity < normalOpacity), widths);
                check(`status icon ${label}: the open menu keeps its position and size`,
                    openFrames.every(frame => frame.bounds.every((value, i) => value === bounds[i])),
                    {before: bounds, frames: openFrames.map(frame => frame.bounds)});
            }
        } finally {
            menu.close({animate: false});
            menu._arrowAlignment = arrowAlignment;
        }
        await hideFixtures();
        other.show();
        await paintFrame();
        check('status icon leave: disable fixture arrives', await finish());
        await paintFrame();
        await start();
        const disableCopy = await firstPaint(() => other.hide(), () => {
            feature._leaves.get(other)?.timeline.pause();
            return leaveCopy(other);
        });
        check('status icon leave: a copy is in uiGroup before disable',
            disableCopy && uiGroup.get_children().includes(disableCopy));
        settings.set_boolean('status-icons-enabled', false);
        check('status icon arrival: feature disabled mid-arrival',
            await poll(() => !ext.stateObj._features.has('status-icons')));
        await paintFrame();
        await paintFrame();
        arrivalStageWarnings = panelStageWarnings(arrivalLogOffset);
        check('status icon arrival: disable clears motion and restores the stock layout managers',
            groupLayout._arrivalDeficit === 0 && rowLayout.layout._arrivalDeficit === 0 &&
            dummy.opacity === normalOpacity && translationsReset() &&
            row.layout_manager === rowLayout.original && group.layout_manager === originalGroupLayout);
        check('status icon leave: disable clears slots and removes the copy from uiGroup',
            !feature._leaves.size && !uiGroup.get_children().includes(disableCopy));
    } finally {
        emptyGroup?.destroy();
        nestedGroup?.destroy();
        crossGroup?.destroy();
        group?.destroy();
        keys.forEach(([store, key], i) => store.set_value(key, saved[i]));
        if (saved[0].get_boolean())
            await featureReady(ext, 'status-icons');
        await restoreScale?.();
        await paintFrame();
    }
    const errors = [...shellErrorsSince(offset, /JS ERROR|CRITICAL/),
        ...(arrivalStageWarnings ?? panelStageWarnings(arrivalLogOffset))];
    check('status icon arrival: clean Shell log', errors.length === 0, errors);
}

export {statusIconArrival};
