import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {
    allocatedBounds,
    expectedTopBarHeights,
    featureReady,
    log,
    paintFrame,
    poll,
    probeScale,
    shellErrorsMatching,
    shellLogOffset,
    shot,
    wait,
} from '../common.js';

async function topbarEdges(ext, check) {
    const requestedScale = Number(GLib.getenv('PROBE_SCALE') || 1);
    const restoreScale = await probeScale(check, requestedScale, true);
    const greeter = Main.sessionMode.isGreeter;
    const rtl = Main.panel.get_text_direction() === Clutter.TextDirection.RTL;
    const edgeX = (monitor, side, inset = 0) => (side === 'left') !== rtl
        ? monitor.x + inset : monitor.x + monitor.width - Math.max(1, inset);
    const edges = ext.stateObj._panelEdges;
    const settings = ext.stateObj._settings;
    const pointer = global.stage.context.get_backend().get_default_seat()
        .create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const touch = global.stage.context.get_backend().get_default_seat()
        .create_virtual_device(Clutter.InputDeviceType.TOUCHSCREEN_DEVICE);
    const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const saved = greeter ? [[desktop, 'enable-hot-corners']] :
        ['hot-corner-top-left', 'taskbar-position', 'taskbar-always-show'].map(key => [settings, key]);
    const original = saved.map(([object, key]) => [object, key, object.get_user_value(key)]);
    const move = async (x, y) => {
        pointer.notify_absolute_motion(GLib.get_monotonic_time(), Math.round(x), Math.round(y));
        await wait(120);
        await paintFrame();
    };
    const activate = async (x, y, tap = false) => {
        if (tap)
            touch.notify_touch_down(GLib.get_monotonic_time(), 0, x, y);
        else
            pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
        await wait(50);
        if (tap)
            touch.notify_touch_up(GLib.get_monotonic_time(), 0);
        else
            pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
    };
    const settle = async () => {
        await wait(400);
        await paintFrame();
    };
    const rect = actor => {
        const [x, y] = actor.get_transformed_position();
        const [width, height] = actor.get_transformed_size();
        const node = actor.get_theme_node();
        const paintBox = node.get_background_paint_box(new Clutter.ActorBox({x1: x, y1: y,
            x2: x + width, y2: y + height}));
        // Transparent borders inset the painted pill, despite not contributing
        // to ButtonBox's preferred width. Include them in the regression check.
        return [x, y, width, height, paintBox.x1, paintBox.y1, paintBox.x2, paintBox.y2,
            ...[St.Side.LEFT, St.Side.RIGHT, St.Side.TOP, St.Side.BOTTOM].map(side => node.get_border_width(side)),
            ...[St.Corner.TOPLEFT, St.Corner.TOPRIGHT, St.Corner.BOTTOMLEFT, St.Corner.BOTTOMRIGHT]
                .map(corner => node.get_border_radius(corner))];
    };
    const same = (a, b) => a.length === b.length && a.every((value, i) => Math.abs(value - b[i]) <= 1);
    const measure = async suffix => {
        await featureReady(ext);
        await wait(350);
        await paintFrame();
        const monitor = Main.layoutManager.primaryMonitor;
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const clock = ext.stateObj._features.get('clock-left')?._clockBox;
        const rightButton = edges._edges[1]?.button;
        const last = rightButton?.container;
        const leftButton = Main.panel.statusArea.dateMenu;
        check(`topbar-edges ${suffix}: clock and last right item are mapped`, clock?.mapped && last?.mapped);
        if (!clock?.mapped || !last?.mapped)
            return;
        const [clockX] = clock.get_transformed_position();
        const [clockWidth] = clock.get_transformed_size();
        const [rightX] = last.get_transformed_position();
        const [rightWidth] = last.get_transformed_size();
        const left = rtl ? monitor.x + monitor.width - clockX - clockWidth : clockX - monitor.x;
        // Status buttons paint inside their side borders, 24px from the edge.
        const border = rightButton.get_theme_node().get_border_width(rtl ? St.Side.LEFT : St.Side.RIGHT);
        const right = (rtl ? rightX - monitor.x : monitor.x + monitor.width - rightX - rightWidth) + border;
        const details = {left, right, border, rtl, expected: 24 * scale, uiScale: scale, textScale: desktop.get_double('text-scaling-factor'),
            monitorScale: global.display.get_monitor_scale(monitor.index), mode: Main.sessionMode.currentMode};
        log(`topbar-edges ${suffix}: ${JSON.stringify(details)}`);
        const name = suffix === 'user' || greeter ? 'topbar-edges' : `topbar-edges-${suffix}`;
        await move(monitor.x + monitor.width / 2, monitor.y + monitor.height / 2);
        await shot(name, Main.panel, 0);
        check(`topbar-edges ${suffix}: clock starts at 24px`, Math.abs(left - 24 * scale) <= 1, details);
        check(`topbar-edges ${suffix}: last right highlight ends at 24px`, Math.abs(right - 24 * scale) <= 1, details);
        const node = clock.get_theme_node();
        check(`topbar-edges ${suffix}: clock pill keeps symmetric inner padding`,
            node.get_padding(St.Side.LEFT) === node.get_padding(St.Side.RIGHT));
        check(`topbar-edges ${suffix}: last right button is Quick Settings`,
            rightButton === Main.panel.statusArea.quickSettings);

        // Compare the same styling with and without the edge hit areas.
        const baselines = [];
        const compact = expectedTopBarHeights().compact;
        edges.disable();
        try {
            if (compact)
                Main.panel.add_style_class_name('andromeda-compact');
            await settle();
            for (const [side, button, pill] of [['left', leftButton, clock], ['right', rightButton, rightButton]]) {
                const [x, y] = button.get_transformed_position();
                await move(x + button.width / 2, y + button.height / 2);
                baselines.push(rect(pill));
                await shot(`${name}-${side}-hover-before`, Main.panel, 0);
            }
        } finally {
            edges.enable();
            await settle();
        }
        const click = async (side, button, pill, x, y, label, tap = false) => {
            button.menu.close();
            await settle();
            await move(monitor.x + monitor.width / 2, monitor.y + monitor.height / 2);
            await move(x, y);
            // Corner arrival may open the overview. Wait for that animation,
            // but keep it open: the following click must still reach the button.
            await settle();
            const picked = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y);
            check(`topbar-edges ${suffix}: ${label} picks ${side} button`,
                picked === button || button.contains(picked), {x, y, picked: picked?.name});
            check(`topbar-edges ${suffix}: ${label} hovers the original pill`, button.hover);
            check(`topbar-edges ${suffix}: ${label} hover pill unchanged within 1px`,
                same(baselines[side === 'left' ? 0 : 1], rect(pill)));
            if (label === 'gap midpoint')
                await shot(`${name}-${side}-hover`, Main.panel, 0);
            await activate(x, y, tap);
            const opened = await poll(() => button.menu.isOpen, 1500);
            check(`topbar-edges ${suffix}: ${label} opens ${side} menu`, opened, {x, y});
            await settle();
            check(`topbar-edges ${suffix}: ${label} active pill unchanged within 1px`,
                same(baselines[side === 'left' ? 0 : 1], rect(pill)));
            if (label === 'exact corner')
                await shot(`${name}-${side}-open`, global.stage, 0);
            button.menu.close();
            await settle();
            if (Main.overview.visibleTarget) {
                Main.overview.hide();
                await settle();
            }
        };
        if (leftButton.reactive) {
            for (const [x, y, label] of [[edgeX(monitor, 'left'), monitor.y + 5, 'edge at y=5'],
                [edgeX(monitor, 'left', 12 * scale), monitor.y + 5, 'gap midpoint'],
                [edgeX(monitor, 'left'), monitor.y, 'exact corner'],
                [edgeX(monitor, 'left'), monitor.y + Main.panel.height - 1, 'bottom of bar']])
                await click('left', leftButton, clock, x, y, label);
            await click('left', leftButton, clock, edgeX(monitor, 'left', 12 * scale), monitor.y + 5, 'tap gap midpoint', true);
        } else {
            // ClockPosition intentionally keeps private calendar data unavailable.
            check(`topbar-edges ${suffix}: lock/login clock and its extension stay non-reactive`,
                !leftButton.reactive && !edges._edges[0]?.actor.reactive);
        }
        for (const [x, y, label] of [[edgeX(monitor, 'right'), monitor.y + 5, 'edge at y=5'],
            [edgeX(monitor, 'right', 12 * scale), monitor.y + 5, 'gap midpoint'],
            [edgeX(monitor, 'right'), monitor.y, 'exact corner'],
            [edgeX(monitor, 'right'), monitor.y + Main.panel.height - 1, 'bottom of bar']])
            await click('right', rightButton, rightButton, x, y, label);
        await click('right', rightButton, rightButton, edgeX(monitor, 'right', 12 * scale),
            monitor.y + 5, 'tap gap midpoint', true);
        await move(monitor.x + monitor.width / 2, monitor.y + monitor.height / 2);
    };
    try {
        // Let QS text settle at the new resource scale before counting warnings.
        const warmQs = Main.panel.statusArea.quickSettings.menu;
        warmQs.open({animate: false});
        try {
            await paintFrame();
            await paintFrame();
        } finally {
            warmQs.close({animate: false});
        }
        await wait(80);
        const errorOffset = shellLogOffset();
        check('topbar-edges: isolated settings backend', GLib.getenv('GSETTINGS_BACKEND') === 'keyfile');
        if (greeter) {
            desktop.set_boolean('enable-hot-corners', true);
        } else {
            settings.set_string('taskbar-position', 'bottom');
            settings.set_string('hot-corner-top-left', 'overview');
            await featureReady(ext, 'hot-corners');
        }
        await settle();
        if (greeter) {
            check('topbar-edges: stock pressure hot corner enabled on the greeter',
                Main.layoutManager.hotCorners.some(corner => !!corner?._pressureBarrier));
        } else {
            const hotCorners = ext.stateObj._features.get('hot-corners');
            check('topbar-edges: Andromeda owns the user pressure corners',
                Main.layoutManager.hotCorners.length === 0 && hotCorners?._corners.some(corner =>
                    corner.name === 'top-left' && corner.action === 'overview' && corner.barriers.length === 2));
        }
        check('topbar-edges: requested real monitor scale applied',
            Math.abs(global.display.get_monitor_scale(Main.layoutManager.primaryIndex) - requestedScale) < 0.01,
            {requestedScale, applied: restoreScale?.scale});
        check('topbar-edges: requested text scale is active',
            desktop.get_double('text-scaling-factor') === Number(GLib.getenv('PROBE_TEXT_SCALE') || 1));
        await measure(greeter ? 'gdm' : 'user');
        if (!greeter) {
            Main.sessionMode.pushMode('unlock-dialog');
            try {
                await measure('unlock-dialog');
            } finally {
                Main.sessionMode.popMode('unlock-dialog');
                await featureReady(ext);
            }
            // Reparenting and restyling the stock panel must preserve both insets.
            await measure('restored');

            const monitor = Main.layoutManager.primaryMonitor;
            const deskSettings = ['clock-left-enabled', 'desks-enabled']
                .map(key => [key, settings.get_user_value(key)]);
            try {
                settings.set_boolean('clock-left-enabled', false);
                settings.set_boolean('desks-enabled', true);
                const desk = await featureReady(ext, 'desk-label');
                await settle();
                const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
                const x = edgeX(monitor, 'left', 12 * scale), y = monitor.y + 5;
                const leftEdgeOwner = () => {
                    const picked = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y);
                    return picked?.name === 'andromeda-panel-edge-hit-area' ? picked.get_parent() : null;
                };
                await move(x, y);
                check('topbar-edges: with the desk switcher in the taskbar the empty left box has no edge item',
                    !leftEdgeOwner() &&
                    !desk._panel.container.get_parent(), {owner: leftEdgeOwner()?.toString()});
                await activate(x, y);
                await settle();
                check('topbar-edges: clicking the empty left gap opens no top bar menu',
                    !Main.panel.menuManager.activeMenu);
                Main.panel.menuManager.activeMenu?.close({animate: false});

            } finally {
                for (const [key, value] of deskSettings) {
                    if (value)
                        settings.set_value(key, value);
                    else
                        settings.reset(key);
                }
                await featureReady(ext);
                await settle();
            }

            const PanelMenu = await import('resource:///org/gnome/shell/ui/panelMenu.js');
            const added = new PanelMenu.Button(0, 'Probe edge button');
            added.add_child(new St.Label({text: 'Edge'}));
            added.menu.addMenuItem(new PopupMenu.PopupMenuItem('Probe edge menu'));
            try {
                Main.panel.addToStatusArea('andromeda-probe-edge', added, -1, 'right');
                Main.panel._rightBox.set_child_above_sibling(added.container, null);
                await settle();
                const x = edgeX(monitor, 'right'), y = monitor.y + 5;
                await move(x, y);
                const picked = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y);
                check('topbar-edges: late-added last right button owns the right strip',
                    picked === added || added.contains(picked));
                await activate(x, y);
                check('topbar-edges: late-added right button opens its own menu', await poll(() => added.menu.isOpen));
                added.menu.close();
                await settle();
                const qs = Main.panel.statusArea.quickSettings;
                Main.panel._rightBox.set_child_below_sibling(added.container, qs.container);
                await settle();
                const afterReorder = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y);
                check('topbar-edges: reordering without reparenting returns the right strip to QS',
                    afterReorder === qs || qs.contains(afterReorder));
                Main.panel._rightBox.set_child_above_sibling(added.container, null);
                await settle();
                const reorderedBack = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y);
                check('topbar-edges: reordering back restores the temporary button hit area',
                    reorderedBack === added || added.contains(reorderedBack));
                added.container.hide();
                await settle();
                const afterHide = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y);
                check('topbar-edges: hiding the last button returns the right strip to QS',
                    afterHide === qs || qs.contains(afterHide));
                added.container.show();
                await settle();
            } finally {
                added.destroy();
                await settle();
            }
            const afterDestroy = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE,
                edgeX(monitor, 'right'), monitor.y + 5);
            const qs = Main.panel.statusArea.quickSettings;
            check('topbar-edges: destroying the last button returns the right strip to QS',
                afterDestroy === qs || qs.contains(afterDestroy));

            settings.set_boolean('taskbar-always-show', true);
            const railSide = rtl ? 'right' : 'left';
            settings.set_string('taskbar-position', railSide);
            const taskbar = await featureReady(ext, 'taskbar');
            const startRail = () => taskbar?._bars.find(bar => bar.monitorIndex === monitor.index &&
                bar._edgeName === railSide && bar.mapped);
            check(`topbar-edges: primary ${railSide} rail is mapped`, await poll(startRail, 4000));
            const rail = startRail();
            if (rail) {
                await settle();
                const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
                const railWidth = rail._restingRect.width;
                const clock = ext.stateObj._features.get('clock-left')._clockBox;
                const clockBounds = allocatedBounds(clock);
                const actual = rtl ? monitor.x + monitor.width - clockBounds.right : clockBounds.x - monitor.x;
                const expected = railWidth + 24 * scale;
                check('topbar-edges: clock inset equals rail width plus 24px',
                    Math.abs(actual - expected) <= 1, {actual, expected, railWidth});
                const area = edges._edges[0]?.actor;
                check('topbar-edges: left hit area spans the full inset and bar height', area &&
                    (rtl ? Math.abs(allocatedBounds(area).right - monitor.x - monitor.width) :
                        Math.abs(allocatedBounds(area).x - monitor.x)) <= 1 &&
                    Math.abs(allocatedBounds(area).width - expected) <= 1 &&
                    Math.abs(allocatedBounds(area).height - Main.panel.height) <= 1);
                const {menu} = Main.panel.statusArea.dateMenu;
                // The launcher owns the rail's column. Click the visible gap and its boundary with the rail.
                for (const [offset, label] of [[railWidth + 12 * scale, 'gap midpoint'], [railWidth, 'rail inner edge']]) {
                    const insidePanel = offset + Number(rtl && offset === railWidth);
                    await move(edgeX(monitor, 'left', insidePanel), monitor.y + 5);
                    await activate();
                    check(`topbar-edges: side rail ${label} opens the calendar`, await poll(() => menu.isOpen));
                    menu.close({animate: false});
                    await settle();
                }
            }
        }
        for (const monitor of Main.layoutManager.monitors.filter(item => item.index !== Main.layoutManager.primaryIndex)) {
            for (const x of [monitor.x, monitor.x + monitor.width - 1]) {
                const picked = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, monitor.y);
                check(`topbar-edges: secondary ${monitor.index} corner ${x} stays outside the panel`,
                    picked !== Main.panel && !Main.panel.contains(picked));
            }
        }
        check('topbar-edges: no JS errors, criticals or allocation warnings',
            shellErrorsMatching(errorOffset, /JS ERROR|CRITICAL|Can't update stage views/).length === 0);
    } finally {
        pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
        // Mutter's input thread handles the release in an idle; disposing the device first
        // makes notify_button_in_impl read freed memory (SIGSEGV).
        await paintFrame();
        await paintFrame();
        pointer.run_dispose();
        touch.run_dispose();
        for (const [object, key, value] of original) {
            if (value)
                object.set_value(key, value);
            else
                object.reset(key);
        }
        await restoreScale?.();
    }
}

export {topbarEdges};
