import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import {ensureActorVisibleInScrollView} from 'resource:///org/gnome/shell/misc/animationUtils.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {
    allocatedBounds,
    checkClockPill,
    displayConfigCall,
    expectedTopBarHeights,
    featureReady,
    mode,
    paintFrame,
    poll,
    probeScale,
    readShellLogSince,
    shellLogOffset,
    shot,
    spawnTaskbarWindow,
    waitForCheck,
    windowMotionDone,
} from '../common.js';

async function secondaryTopBar(ext, check) {
    const layout = Main.layoutManager;
    if (layout.monitors.length < 2) {
        const selected = mode === 'secondary-top-bar' ||
            GLib.getenv('PROBE_STEPS')?.split(',').some(name => name.trim() === 'secondaryTopBar');
        if (selected)
            check('secondary-top-bar: needs MONITOR2', false);
        return;
    }

    const offset = shellLogOffset();
    const settings = ext.stateObj._settings;
    const key = 'secondary-top-bar-enabled';
    const wasEnabled = settings.get_boolean(key);
    const keys = ['taskbar-position', 'taskbar-always-show', 'bar-size'];
    const savedSettings = keys.map(name => [name, settings.get_user_value(name)]);
    const {menu} = Main.panel.statusArea.dateMenu;
    const primaryQS = Main.panel.statusArea.quickSettings;
    const qsMenu = primaryQS.menu;
    const {topBarRect} = await import(`file://${ext.path}/lib/topBars.js`);
    const pointer = global.stage.context.get_backend().get_default_seat()
        .create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const move = async (x, y) => {
        pointer.notify_absolute_motion(GLib.get_monotonic_time(), Math.round(x), Math.round(y));
        await paintFrame();
    };
    const clickAt = async (x, y) => {
        await move(x, y);
        pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
        pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
    };
    const click = async (actor, via = null) => {
        // In the headless shell a jump across outputs along the top edge is clamped at the
        // shared edge; start from the target output's center.
        if (via)
            await move(via.x + via.width / 2, via.y + via.height / 2);
        const {x, y, width, height} = allocatedBounds(actor);
        await clickAt(x + width / 2, y + height / 2);
    };
    const until = (name, predicate, detail) =>
        waitForCheck(`secondary-top-bar: ${name}`, predicate, check, detail);
    const workArea = monitor => {
        const {x, y, width, height} = layout.getWorkAreaForMonitor(monitor.index);
        return {x, y, width, height};
    };
    const maxHeight = (actor, monitor, source = null) => {
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const area = workArea(monitor);
        let height = area.height - actor.margin_top - actor.margin_bottom;
        if (source) {
            const node = actor.get_theme_node();
            const insets = [St.Side.TOP, St.Side.BOTTOM].reduce((sum, side) =>
                sum + node.get_padding(side) + node.get_border_width(side), 0);
            const top = allocatedBounds(source).bottom + node.get_length('-boxpointer-gap');
            height -= insets + Math.max(0, top - area.y);
        }
        return Math.max(1, source ? Math.floor(height / scale) : Math.round(height / scale));
    };
    const iconCount = actor => {
        if (!actor.visible)
            return 0;
        const icon = actor._andromedaStatusIcon;
        if (icon)
            return actor.get_children().includes(icon) ? iconCount(icon) : 0;
        if (actor instanceof St.Icon || actor instanceof St.DrawingArea)
            return 1;
        return actor.get_children().reduce((sum, child) => sum + iconCount(child), 0);
    };
    const opaque = surface => ext.stateObj._features.get('status-bar')?.isOpaque(surface) === true;
    const inside = (actor, monitor) => {
        const {x, y, right, bottom, width, height} = allocatedBounds(actor);
        return width > 0 && height > 0 && x >= monitor.x - 1 && y >= monitor.y - 1 &&
            right <= monitor.x + monitor.width + 1 && bottom <= monitor.y + monitor.height + 1;
    };
    const destroyed = new Set();
    let restoreScale, restoreOutputs, client;
    try {
        const scale = Number(GLib.getenv('PROBE_SCALE') || 1);
        if (scale !== 1)
            restoreScale = await probeScale(check, scale, true);
        await until('requested scale active on both monitors', () =>
            layout.monitors.every(monitor => Math.abs(global.display.get_monitor_scale(monitor.index) - scale) < 0.01));
        const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        const textScale = desktop.get_double('text-scaling-factor');
        check('secondary-top-bar: requested text scale is active', textScale === Number(GLib.getenv('PROBE_TEXT_SCALE') || 1));
        settings.set_string('taskbar-position', 'bottom');
        settings.set_boolean(key, true);
        const feature = await featureReady(ext, 'secondary-top-bar');
        const primary = layout.primaryMonitor;
        const secondary = layout.monitors.find(monitor => monitor.index !== layout.primaryIndex);
        let bar;
        const secondarySize = expectedTopBarHeights(secondary);
        await until('only secondary monitors have a bar of the specified height and monitor width', () => {
            bar = feature._bars.get(secondary);
            if (!bar?.mapped || feature._bars.has(primary) || feature._bars.size !== layout.monitors.length - 1)
                return false;
            const {x, y, width, height} = allocatedBounds(bar);
            return Math.round(x) === secondary.x && Math.round(y) === secondary.y &&
                Math.round(width) === secondary.width && Math.abs(height - secondarySize.bar) <= secondarySize.scale;
        });
        if (!bar)
            return;
        await until('the secondary work area begins below the bar', () => workArea(secondary).y === secondary.y + bar.height);
        const pill = bar.statusPill;
        const scaleFactor = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const insets = () => {
            const clock = allocatedBounds(bar.clockButton.child);
            const status = allocatedBounds(pill);
            // The status highlight sits inside its side border. The clock fills its box.
            const border = pill.get_theme_node().get_border_width(St.Side.RIGHT);
            return {left: clock.x - secondary.x, right: secondary.x + secondary.width - status.right + border,
                clear: clock.width > 0 && status.width > 0 && clock.right <= status.x};
        };
        const checkInsets = (label, leftWidth = 0, rightWidth = 0) => until(
            `the clock and status pill keep 24px insets ${label}`, () => {
                const {left, right, clear} = insets();
                return clear && Math.abs(left - leftWidth - 24 * scaleFactor) <= 1 &&
                    Math.abs(right - rightWidth - 24 * scaleFactor) <= 1;
            }, () => ({...insets(), leftWidth, rightWidth, scaleFactor, textScale}));
        await checkInsets('with no side rail');
        checkClockPill('secondary-top-bar', bar.clockButton, bar.clockButton.child, check);

        const clickSecondary = actor => click(actor, secondary);
        const clickGap = async (right, inset = 0, row = 0) => {
            await move(secondary.x + secondary.width / 2, secondary.y + secondary.height / 2);
            await clickAt(secondary.x + (right ? secondary.width - 1 - inset : inset), secondary.y + row);
        };
        const primaryClock = Main.panel.statusArea.dateMenu;
        menu.close({animate: false});
        // Warm the virtual pointer away from the hot corner before its first click.
        await move(primary.x + primary.width / 2, primary.y + primary.height / 2);
        await clickGap(false);
        await until('clicking the top-left corner opens the calendar inside its monitor', () =>
            menu.isOpen && menu.sourceActor === bar.clockButton &&
            menu._boxPointer._sourceActor === bar.clockButton && inside(menu.actor, secondary));
        check('secondary-top-bar: calendar max-height uses the secondary work area',
            (menu.actor.get_style() ?? '').includes(`max-height: ${maxHeight(menu.actor, secondary)}px`));
        // The checked pill and the clock text match the panel's clock (stock #panel uses tabular digits).
        const clockBox = bar.clockButton.child;
        const panelClock = Main.panel.statusArea.dateMenu.get_first_child().get_children()
            .find(child => child.has_style_class_name?.('chromeos-clock'));
        check('secondary-top-bar: the checked clock pill fills the bar like the panel clock',
            Math.round(allocatedBounds(clockBox).height + clockBox.margin_top + clockBox.margin_bottom) ===
                Math.round(allocatedBounds(bar.clockButton).height),
            {box: allocatedBounds(clockBox), margins: [clockBox.margin_top, clockBox.margin_bottom],
                button: allocatedBounds(bar.clockButton)});
        if (secondarySize.compact === expectedTopBarHeights(primary).compact) {
            check('secondary-top-bar: same-size bars have matching clock widths',
                Math.abs(allocatedBounds(clockBox).width - allocatedBounds(panelClock).width) < 1,
                {secondary: allocatedBounds(clockBox).width, panel: allocatedBounds(panelClock).width});
        }
        if (mode === 'shots') {
            await shot('secondary-top-bar', bar, 0);
            await shot('secondary-top-bar-calendar', menu.actor);
        }
        menu.close();
        await until('closing the calendar restores the primary anchor', () => !menu.actor.visible &&
            menu.sourceActor === primaryClock && menu._boxPointer._sourceActor === primaryClock);
        await click(primaryClock, primary);
        await until('the primary clock opens the same calendar on the primary', () =>
            menu.isOpen && menu.sourceActor === primaryClock && inside(menu.actor, primary) &&
            global.stage.get_grab_actor() === menu.actor);
        await clickSecondary(bar.clockButton);
        await until('clicking the secondary clock switches the open calendar to its monitor', () =>
            menu.isOpen && menu.sourceActor === bar.clockButton && inside(menu.actor, secondary));
        await click(primaryClock, primary);
        await until('clicking the primary switches the open calendar back', () =>
            menu.isOpen && menu.sourceActor === primaryClock && inside(menu.actor, primary));
        menu.close({animate: false});
        await paintFrame();

        await until('status pill mirrors visible QS icons', () => {
            if (!pill?.mapped || !inside(pill, secondary))
                return false;
            const count = iconCount(primaryQS._indicators);
            return count > 0 && iconCount(pill.child) === count;
        });
        if (!pill?.mapped)
            return;

        const qsFeature = await featureReady(ext, 'quick-settings');
        const qsPointer = qsMenu._boxPointer;
        const qsOn = (button, monitor) => qsMenu.isOpen && qsMenu.sourceActor === button &&
            qsPointer._sourceActor === button && !qsFeature?._shadeReveal?.running &&
            inside(qsPointer, monitor) && global.stage.get_grab_actor() === qsMenu.actor;
        await clickGap(true);
        await until('clicking the top-right corner opens QS above the secondary work area bottom', () => {
            const area = workArea(secondary);
            return qsOn(pill, secondary) && allocatedBounds(qsPointer).bottom <= area.y + area.height + 1;
        }, () => ({pointer: allocatedBounds(qsPointer), workArea: workArea(secondary)}));
        check('secondary-top-bar: QS max-height uses the secondary work area',
            (qsPointer.get_style() ?? '').includes(`max-height: ${maxHeight(qsPointer, secondary, pill)}px`));
        check('secondary-top-bar: the pressed look follows QS to the pill',
            pill.has_style_pseudo_class('checked') && !primaryQS.has_style_pseudo_class('active'));
        if (mode === 'shots' && qsOn(pill, secondary))
            await shot('secondary-top-bar-qs', qsPointer);
        await click(primaryQS, primary);
        await until('one click on primary QS brings the open menu back', () => qsOn(primaryQS, primary));
        await clickSecondary(pill);
        await until('one click on the pill moves the open primary QS', () => qsOn(pill, secondary));
        await clickSecondary(bar.clockButton);
        await until('the secondary clock switches from QS to the calendar in one click', () =>
            !qsMenu.isOpen && menu.isOpen && menu.sourceActor === bar.clockButton && inside(menu.actor, secondary));
        await clickSecondary(pill);
        await until('the secondary pill switches from calendar to QS in one click', () =>
            !menu.isOpen && qsOn(pill, secondary));
        const tile = qsMenu._grid.get_children().find(item => item._menuButton?.mapped && item._menuButton.reactive);
        check('secondary-top-bar: a QS tile has a detail button', Boolean(tile),
            tile?.constructor.name ?? 'no QS tile with a detail button');
        if (tile) {
            const button = tile._menuButton;
            const scroll = qsMenu.box.get_first_child();
            if (scroll instanceof St.ScrollView) {
                ensureActorVisibleInScrollView(scroll, button);
                await poll(() => !scroll.vadjustment.get_transition('value'));
            }
            await clickSecondary(button);
            const detail = () => qsFeature?._details?._active;
            await until('opening a QS detail page keeps its visible area inside the secondary work area', () => {
                const active = detail();
                const page = active?.menu.actor;
                const area = workArea(secondary);
                if (!qsOn(pill, secondary) || !inside(qsPointer, area) ||
                    active?.item !== tile || !page?.mapped || qsFeature._details.transitioning)
                    return false;
                if (inside(page, area))
                    return true;
                const viewport = scroll instanceof St.ScrollView && scroll.child;
                if (!viewport?.clip_to_view || !viewport.contains(page) || !inside(scroll, area))
                    return false;
                // A tall page can extend past its clipping viewport, but its bottom
                // must be reachable within the actual scroll range.
                const bounds = allocatedBounds(page);
                const view = allocatedBounds(scroll);
                const {value, upper, page_size: pageSize} = scroll.vadjustment;
                return bounds.width > 0 && bounds.height > 0 && bounds.y < view.bottom && bounds.bottom > view.y &&
                    bounds.right <= view.right + 1 && bounds.x >= view.x - 1 &&
                    bounds.bottom <= view.bottom + upper - pageSize - value + 1;
            }, () => {
                const page = detail()?.menu.actor;
                return {tile: tile.constructor.name, pointer: allocatedBounds(qsPointer),
                    page: page?.mapped && allocatedBounds(page), workArea: workArea(secondary)};
            });
        }
        Main.panel.toggleQuickSettings();
        await until('the QS shortcut handler moves the open menu to the primary', () => qsOn(primaryQS, primary));
        await clickSecondary(pill);
        await until('QS returns to the pill before close', () => qsOn(pill, secondary));
        qsMenu.close({animate: false});
        await until('closing QS restores the stock primary anchor', () =>
            !qsMenu.actor.visible && qsMenu.sourceActor === primaryQS && qsMenu._boxPointer._sourceActor === primaryQS);

        const editor = qsFeature?._edit;
        if (editor) {
            // Build the edit page on the primary first, so the entry from the pill takes the
            // clean-page fast path, which must still size the page for the secondary.
            await click(primaryQS, primary);
            await until('QS opens on the primary for an edit-page prebuild', () => qsOn(primaryQS, primary));
            editor.enter();
            await until('the edit page mounts on the primary', () => editor.editing && editor._pageMounted && !editor._mountId);
            editor.leave(false);
            await until('edit mode leaves on the primary', () => !editor.editing);
            qsMenu.close({animate: false});
            await until('QS closes before the secondary edit entry', () =>
                !qsMenu.actor.visible && qsMenu.sourceActor === primaryQS);
            await clickSecondary(pill);
            await until('QS reopens on the pill for edit mode', () => qsOn(pill, secondary));
            editor.enter();
            const expected = `max-height: ${Math.max(120,
                workArea(secondary).height / St.ThemeContext.get_for_stage(global.stage).scale_factor - 144)}px;`;
            await until('edit mode from the pill sizes its page for the secondary work area', () =>
                editor.editing && editor._pageMounted && editor._pageMonitorIndex === secondary.index &&
                editor._scroll?.get_style() === expected,
            () => ({editing: editor.editing, mounted: editor._pageMounted, monitor: editor._pageMonitorIndex,
                style: editor._scroll?.get_style() ?? null, expected}));
            editor.leave(false);
            await until('edit mode leaves on the secondary', () => !editor.editing);
            qsMenu.close({animate: false});
            await until('QS closes after the secondary edit check', () =>
                !qsMenu.actor.visible && qsMenu.sourceActor === primaryQS);
        }

        settings.set_boolean('taskbar-always-show', true);
        const taskbar = await featureReady(ext, 'taskbar');
        for (const edge of ['left', 'right']) {
            settings.set_string('taskbar-position', edge);
            let rail;
            await until(`the ${edge} side rail is mapped`, () => {
                rail = taskbar?._bars.find(item => item.monitorIndex === secondary.index &&
                    item._edgeName === edge && item.mapped);
                return !!rail;
            });
            if (!rail)
                continue;
            const {width} = rail._restingRect;
            const right = edge === 'right';
            await checkInsets(`with a ${edge} side rail`, right ? 0 : width, right ? width : 0);
            await clickGap(right, width + 12 * scaleFactor, Math.round(bar.height) - 1);
            await until(`the ${edge} gap beside the side rail opens its menu`, () => right ? qsOn(pill, secondary) :
                menu.isOpen && menu.sourceActor === bar.clockButton && inside(menu.actor, secondary), () => ({
                qsOpen: qsMenu.isOpen, qsSource: qsMenu.sourceActor === pill, qsPointer: allocatedBounds(qsPointer),
                qsInside: inside(qsPointer, secondary), grab: global.stage.get_grab_actor()?.constructor.name,
                calendarOpen: menu.isOpen, pill: allocatedBounds(pill), rail: rail._restingRect,
                hit: global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE,
                    secondary.x + secondary.width - 1 - width - 12 * scaleFactor, secondary.y + Math.round(bar.height) - 1)
                    ?.constructor.name}));
            menu.close({animate: false});
            qsMenu.close({animate: false});
            await paintFrame();
        }
        settings.set_string('taskbar-position', 'bottom');
        await checkInsets('after returning the rail to the bottom');

        client = spawnTaskbarWindow(ext, 'org.probe.SecondaryTopBar');
        const pid = Number(client.get_identifier());
        let window;
        await until('the test client maps', () => {
            window = global.display.list_all_windows().find(candidate => candidate.get_pid() === pid);
            return window && windowMotionDone(window);
        });
        if (!window)
            return;
        window.move_to_monitor(secondary.index);
        await until('the test window moves to the secondary monitor', () => window.get_monitor() === secondary.index);
        await until('the floating window leaves the secondary bar transparent', () => !opaque(bar.surface));
        const primaryOpaque = opaque(Main.panel);
        window.maximize();
        await until('maximizing makes only the secondary bar opaque', () =>
            window.is_maximized() && window.get_frame_rect().y === workArea(secondary).y &&
            opaque(bar.surface) && opaque(Main.panel) === primaryOpaque);
        window.make_fullscreen();
        await until('fullscreen hides the secondary bar', () => secondary.inFullscreen && !bar.mapped);
        window.unmake_fullscreen();
        await until('leaving fullscreen restores the secondary bar', () => !secondary.inFullscreen &&
            bar.mapped && !ext.stateObj._features.get('fullscreen-bar-slide')?.isSliding(secondary.index));
        client.force_exit();
        client = null;
        await until('the test client has closed', () =>
            !global.display.list_all_windows().some(candidate => candidate.get_pid() === pid));

        await clickSecondary(bar.clockButton);
        await until('the calendar is open on the secondary before disable', () =>
            menu.isOpen && menu.sourceActor === bar.clockButton);
        bar.connect('destroy', actor => destroyed.add(actor));
        settings.set_boolean(key, false);
        await until('disabling with an open calendar restores the primary and removes the strut', () =>
            destroyed.has(bar) && !menu.isOpen && !menu.actor.visible && menu.sourceActor === primaryClock &&
            menu._boxPointer._sourceActor === primaryClock && !topBarRect(secondary.index) &&
            workArea(secondary).y === secondary.y);
        settings.set_boolean(key, true);
        let rebuilt = await featureReady(ext, 'secondary-top-bar');
        await until('re-enabling restores the secondary bar', () => rebuilt._bars.get(secondary)?.mapped);
        bar = rebuilt._bars.get(secondary);
        if (!bar)
            return;
        const reopenedPill = bar.statusPill;
        await clickSecondary(reopenedPill);
        await until('QS is open on the secondary before disable', () => qsOn(reopenedPill, secondary));
        bar.connect('destroy', actor => destroyed.add(actor));
        settings.set_boolean(key, false);
        await until('disabling with QS open closes the singleton and restores its primary source', () =>
            destroyed.has(bar) && !qsMenu.isOpen && !qsMenu.actor.visible &&
            qsMenu.sourceActor === primaryQS && qsMenu._boxPointer._sourceActor === primaryQS && !topBarRect(secondary.index));
        settings.set_boolean(key, true);
        rebuilt = await featureReady(ext, 'secondary-top-bar');
        settings.set_string('taskbar-position', 'left');
        settings.set_string('bar-size', 'normal');
        const drawer = await featureReady(ext, 'app-drawer');
        const rail = () => taskbar.getBarActor(secondary.index);
        await until('normal top bar and side rail are ready', () => {
            bar = rebuilt._bars.get(secondary);
            return bar?.mapped && bar.has_allocation() && !bar.has_style_class_name('andromeda-compact') &&
                rail()?._edgeName === 'left' && rail().launcher.mapped;
        });
        for (const size of ['compact', 'auto']) {
            const oldBar = rebuilt._bars.get(secondary);
            drawer.open(rail().launcher);
            await until(`drawer is open before switching to ${size}`, () => drawer.isOpen && drawer._actor.mapped);
            settings.set_string('bar-size', size);
            await until(`switching to ${size} closes the drawer and applies the specified bar height`, () => {
                bar = rebuilt._bars.get(secondary);
                const expected = expectedTopBarHeights(secondary);
                return !drawer.isOpen && !drawer._actor.visible && bar?.mapped && bar.has_allocation() &&
                    bar.has_style_class_name('andromeda-compact') === expected.compact &&
                    (size !== 'compact' || bar !== oldBar) && Math.abs(bar.height - expected.bar) <= expected.scale;
            });
        }
        drawer.open(rail().launcher);
        await until('the reopened drawer passes input to the replacement secondary bar', () =>
            drawer._actor.mapped && drawer._actor._passThrough.includes(bar));
        await clickSecondary(bar.statusPill);
        await until('the replacement status pill opens Quick Settings over the drawer', () => qsOn(bar.statusPill, secondary));
        qsMenu.close({animate: false});
        drawer.close(false);
        settings.set_string('taskbar-position', 'bottom');
        await until('the secondary pill returns before unplug', () => rebuilt._bars.get(secondary)?.statusPill.mapped);
        const unpluggedBar = rebuilt._bars.get(secondary);
        if (!unpluggedBar)
            return;
        unpluggedBar.connect('destroy', actor => destroyed.add(actor));

        const [serial, monitors, logical, props] = await displayConfigCall('GetCurrentState');
        const config = logical.map(([x, y, outputScale, transform, isPrimary, outputs]) =>
            [x, y, outputScale, transform, isPrimary, outputs.map(([connector]) => {
                const [, modes] = monitors.find(([spec]) => spec[0] === connector);
                return [connector, modes.find(item => item[6]['is-current']?.unpack())[0], {}];
            })]);
        const apply = (configSerial, rows) => displayConfigCall('ApplyMonitorsConfig',
            new GLib.Variant('(uua(iiduba(ssa{sv}))a{sv})', [configSerial, 1, rows,
                props['layout-mode'] ? {'layout-mode': props['layout-mode']} : {}]));
        restoreOutputs = async () => {
            const [latest] = await displayConfigCall('GetCurrentState');
            await apply(latest, config);
            await until('restoring the outputs rebuilds the secondary bars', () =>
                layout.monitors.length === logical.length && rebuilt._bars.size === logical.length - 1);
        };
        const mainOutput = config.find(row => row[4]);
        await clickSecondary(unpluggedBar.statusPill);
        await until('QS is open on the secondary before unplug', () => qsOn(unpluggedBar.statusPill, secondary));
        await apply(serial, [[0, 0, ...mainOutput.slice(2)]]);
        await until('removing the secondary output destroys its bar and restores QS', () =>
            layout.monitors.length === 1 && destroyed.has(unpluggedBar) && !rebuilt._bars.size &&
            !qsMenu.isOpen && !qsMenu.actor.visible && qsMenu.sourceActor === primaryQS &&
            qsMenu._boxPointer._sourceActor === primaryQS);
    } finally {
        client?.force_exit();
        const drawer = ext.stateObj._features.get('app-drawer');
        if (drawer?._actor.visible)
            drawer.close(false);
        menu.close({animate: false});
        qsMenu.close({animate: false});
        try {
            await restoreOutputs?.();
        } finally {
            try {
                await restoreScale?.();
            } finally {
                settings.set_boolean(key, wasEnabled);
                for (const [name, value] of savedSettings) {
                    if (value)
                        settings.set_value(name, value);
                    else
                        settings.reset(name);
                }
            }
        }
        pointer.run_dispose();
        const errors = readShellLogSince(offset).split('\n')
            .filter(line => /JS ERROR|CRITICAL|Spurious clutter_actor_allocate.*SecondaryBar/.test(line));
        check('secondary-top-bar: lifecycle has no Shell errors', !errors.length, errors);
    }
}

export {secondaryTopBar};
