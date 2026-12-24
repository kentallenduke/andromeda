import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {
    allocatedBounds,
    deskCountFixture,
    disableFeatures,
    expectedTopBarHeights,
    featureReady,
    log,
    mode,
    motionPreferenceSettled,
    out,
    paintFrame,
    paintsActor,
    poll,
    shellErrorsMatching,
    shellLogOffset,
    shot,
    taskbarHover,
    taskbarInputReady,
    taskbarMove,
    wait,
    windowMotionDone,
} from '../common.js';

function checkSideTaskbarLayout(bar, scale, check, label) {
    const contentTop = bar._content.allocation.y1;
    const launcher = bar.launcher.allocation;
    const group = bar.row.allocation;
    const launcherTop = contentTop + launcher.y1;
    const launcherEnd = contentTop + launcher.y2;
    const groupStart = contentTop + group.y1;
    const expectedStart = bar._centered
        ? Math.max(launcherEnd, Math.round((bar.allocation.get_height() - group.get_height()) / 2)) : launcherEnd;
    check(`${label} launcher top is 8dp from the rail top`, Math.abs(launcherTop - 8 * scale) <= 1, {launcherTop});
    check(`${label} group start`, Math.abs(groupStart - expectedStart) <= 1, {groupStart, expectedStart, launcherEnd});
}

async function checkOpaqueBarRestyles(window, statusBar, check) {
    const panel = Main.panel;
    const opaque = () => statusBar.isOpaque(panel);
    const light = () => panel.has_style_class_name('chromeos-status-bar-light');
    const label = 'taskbarPosition: opaque top bar';
    const signals = {};
    const widgets = new Set();
    let count = 0, watched = 0, lightChanged = false;
    const watch = actor => {
        if (actor instanceof St.Widget) {
            actor.connectObject('style-changed', () => count++, 'destroy', () => widgets.delete(actor), signals);
            widgets.add(actor);
            watched++;
        }
        for (const child of actor.get_children())
            watch(child);
    };
    try {
        window.unmaximize();
        const restored = await poll(() => !window.is_maximized() && windowMotionDone(window), 4000, 20);
        check(`${label} fixture unmaximized`, restored);
        if (!restored)
            return;
        const area = Main.layoutManager.getWorkAreaForMonitor(Main.layoutManager.primaryIndex);
        window.move_frame(true, window.get_frame_rect().x, area.y + Math.round(area.height / 4));
        const transparent = await poll(() => !opaque() && windowMotionDone(window), 4000, 20);
        check(`${label} fixture starts below a transparent bar`, transparent);
        if (!transparent)
            return;
        await paintFrame();
        const initialLight = light();
        watch(panel);
        panel.connectObject('notify::style-class', () => { lightChanged ||= light() !== initialLight; }, signals);
        for (const maximized of [true, false]) {
            if (maximized)
                window.maximize();
            else
                window.unmaximize();
            check(`${label} target after ${maximized ? 'maximize' : 'unmaximize'}`,
                await poll(() => window.is_maximized() === maximized && opaque() === maximized &&
                    windowMotionDone(window), 4000, 20));
            await paintFrame();
        }
        if (!lightChanged)
            check(`${label} emits no style changes while ink stays the same`, count === 0, {count, watched});
    } finally {
        for (const widget of widgets)
            widget.disconnectObject(signals);
        log(`${label} style-changed=${count} widgets=${watched} light-changed=${lightChanged}`);
        window.maximize();
        await poll(() => window.is_maximized() && windowMotionDone(window), 4000, 20);
    }
}

// MONITOR=2560x1600 PROBE_SCALE=1|1.6666667|2 PROBE_MODE=shots PROBE_STEPS=taskbarPosition,taskbarAlignment,taskbarEdgeTargets
async function taskbarPosition(ext, check) {
    check('taskbarPosition: isolated probe backend', GLib.getenv('GSETTINGS_BACKEND') === 'keyfile');
    let restoreFeatures;
    const extension = ext.stateObj;
    const original = extension._settings;
    const descriptor = Object.getOwnPropertyDescriptor(extension, 'getSettings');
    const getSettings = extension.getSettings;
    const settings = new Gio.Settings({settings_schema: original.settings_schema,
        backend: Gio.memory_settings_backend_new()});
    for (const key of original.settings_schema.list_keys())
        settings.set_value(key, original.get_value(key));
    settings.set_boolean('taskbar-always-show', true);
    settings.set_boolean('taskbar-centered', true);
    settings.set_boolean('status-bar-enabled', true);
    settings.set_boolean('taskbar-desk-pill-always-show', false);
    settings.set_string('taskbar-position', 'bottom');
    settings.set_boolean('drawer-web-suggestions-asked', true);
    const desks = deskCountFixture(1);
    const savedFavorites = global.settings.get_user_value('favorite-apps');
    const files = [], children = [], windows = [];
    const fixtureId = 'org.gnome.AndromedaPositionTooltip.desktop';
    const errorOffset = shellLogOffset();
    const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
    const rect = actor => {
        const [x, y] = actor.get_transformed_position();
        const [width, height] = actor.get_transformed_size();
        return {x, y, width, height};
    };
    const near = (a, b) => Math.abs(a - b) <= 1;
    const same = (a, b) => ['x', 'y', 'width', 'height'].every(key => near(a[key], b[key]));
    const waitFor = async (name, predicate, timeout = 6000) => {
        check(`taskbarPosition: ${name}`, await poll(predicate, timeout, 20));
    };
    const expectedBar = (monitor, edge) => {
        return edge === 'bottom'
            ? {x: monitor.x, y: monitor.y + monitor.height - 56 * scale, width: monitor.width, height: 56 * scale}
            : {x: edge === 'left' ? monitor.x : monitor.x + monitor.width - 56 * scale,
                y: monitor.y, width: 56 * scale, height: monitor.height};
    };
    const above = (actor, sibling) => {
        while (actor && actor.get_parent() !== Main.uiGroup)
            actor = actor.get_parent();
        const children = Main.uiGroup.get_children();
        return !!actor && children.indexOf(actor) > children.indexOf(sibling);
    };
    const cornerShot = async (edge, centered, maximized) => {
        const monitor = Main.layoutManager.primaryMonitor;
        const width = Math.min(400, monitor.width), height = Math.min(200, monitor.height);
        const subpath = `${centered ? '' : 'start-aligned/'}${maximized ? 'maximized/' : ''}`;
        const directory = `${out}/${subpath}`;
        GLib.mkdir_with_parents(directory, 0o755);
        const name = `taskbar-rev9-${edge}-corner`;
        const file = Gio.File.new_for_path(`${directory}${name}.png`);
        const stream = file.replace(null, false, Gio.FileCreateFlags.NONE, null);
        try {
            await new Shell.Screenshot().screenshot_area(edge === 'left' ? monitor.x : monitor.x + monitor.width - width,
                monitor.y, width, height, stream);
        } finally {
            stream.close(null);
        }
        log(`shot: ${subpath}${name} ${width}x${height}`);
    };
    const cornerShots = async (edge, centered) => {
        const label = `${edge} ${centered ? 'centered' : 'start-aligned'}`;
        const opaque = () => extension._features.get('status-bar').isOpaque(Main.panel);
        const fixture = windows.find(window => window.get_monitor() === Main.layoutManager.primaryIndex);
        await waitFor(`${label} maximized corner screenshot fixture`, () => fixture?.is_maximized() && !fixture.minimized);
        if (fixture?.is_maximized() && !fixture.minimized) {
            await waitFor(`${label} opaque top bar`, opaque);
            await cornerShot(edge, centered, true);
        }
        const visibleWindows = windows.filter(window => !window.minimized);
        for (const window of visibleWindows)
            window.minimize();
        try {
            await waitFor(`${label} transparent top bar`, () => !opaque() &&
                visibleWindows.every(window => !window.get_compositor_private().visible));
            await paintFrame();
            await cornerShot(edge, centered, false);
        } finally {
            for (const window of visibleWindows)
                window.unminimize();
        }
        await wait(400);
    };
    let feature, drawer, paintId = 0;
    try {
        Main.overview.hide();
        extension.disable();
        // All feature constructors now receive the same memory-backed settings;
        // consumers, as well as the taskbar and drawer, see the selected edge.
        extension.getSettings = schema => !schema || schema === original.settings_schema.get_id()
            ? settings : getSettings.call(extension, schema);
        extension.enable();
        await featureReady(ext);
        feature = extension._features.get('taskbar');
        drawer = extension._features.get('app-drawer');
        // The overflow formula below budgets the launcher, Phone Link, dividers and app slots.
        await desks.apply();
        await taskbarInputReady(check, 'taskbarPosition');
        check('taskbarPosition: feature settings use memory backend', feature._settings === settings && drawer._settings === settings);
        await waitFor('initial bars shown', () => feature._bars.length === Main.layoutManager.monitors.length &&
            !feature._deskPillIdle && feature._bars.every(bar =>
                bar.visible && !bar._hidden && bar.translation_y === 0 && !bar.deskSlot.visible));
        const directory = `${GLib.get_user_data_dir()}/applications`;
        GLib.mkdir_with_parents(directory, 0o755);
        const fixtureCount = Math.ceil(Math.max(...Main.layoutManager.monitors.flatMap(monitor =>
            [monitor.width, monitor.height])) / scale / 64) + 8;
        const fixtureIds = Array.from({length: fixtureCount}, (_, i) => i === 0 ? fixtureId
            : `org.gnome.AndromedaPositionOverflow${i}.desktop`);
        for (const [i, id] of fixtureIds.entries()) {
            const file = Gio.File.new_for_path(`${directory}/${id}`);
            check(`taskbarPosition: fixture ${i} unused`, !file.query_exists(null));
            files.push(file);
            GLib.file_set_contents(file.get_path(), `[Desktop Entry]\nType=Application\nName=Taskbar position ${i}\nExec=true\nIcon=utilities-terminal\n`);
        }
        await waitFor('tooltip and overflow fixtures installed', () => fixtureIds.every(id =>
            Shell.AppSystem.get_default().lookup_app(id)), 20000);
        global.settings.set_strv('favorite-apps', fixtureIds);
        // One real maximized client per monitor makes Mutter's interior-edge
        // strut policy visible in both the work-area report and screenshots.
        for (const monitor of Main.layoutManager.monitors) {
            try {
                const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
                launcher.setenv('GDK_BACKEND', 'wayland', true);
                launcher.unsetenv('DISPLAY');
                const display = global.context.get_wayland_compositor()?.get_wayland_display() ?? GLib.getenv('WAYLAND_DISPLAY');
                if (display)
                    launcher.setenv('WAYLAND_DISPLAY', display, true);
                const process = launcher.spawnv(['gjs', '-m', `${ext.path}/tools/probe/taskbar-window.js`,
                    `org.gnome.AndromedaPositionWindow${monitor.index}`]);
                children.push(process);
                const opened = await poll(() => global.display.list_all_windows()
                    .some(window => window.get_pid() === Number(process.get_identifier())), 6000, 20);
                if (!opened) {
                    log(`taskbarPosition: INFO fixture unavailable monitor=${monitor.index}`);
                    continue;
                }
                const window = global.display.list_all_windows().find(candidate => candidate.get_pid() === Number(process.get_identifier()));
                windows.push(window);
                window.move_to_monitor(monitor.index);
                window.maximize();
            } catch (error) {
                log(`taskbarPosition: INFO fixture unavailable monitor=${monitor.index} ${error.message}`);
            }
        }
        await waitFor('bottom baseline content settled', () => feature._bars.every(bar =>
            bar.buttons.has(fixtureId) && [...bar.buttons.values()].every(button => !button._slotAnimating)));
        const qs = Main.panel.statusArea.quickSettings.menu;
        await wait(600);
        const baseline = feature._bars.map(bar => rect(bar));
        const baselineLauncher = rect(feature._bars[0].launcher);
        const panelStyles = [Main.panel, Main.panel._leftBox, Main.panel._rightBox].map(actor => actor.get_style());
        const paddingRestored = () => [Main.panel, Main.panel._leftBox, Main.panel._rightBox]
            .every((actor, i) => actor.get_style() === panelStyles[i]);
        const seat = global.stage.context.get_backend().get_default_seat();
        const pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
        const move = (x, y) => taskbarMove(pointer, x, y);
        const primary = Main.layoutManager.primaryMonitor;
        await move(primary.x + primary.width / 2, primary.y + primary.height / 2);
        const primaryWindow = windows.find(window => window.get_monitor() === primary.index);
        check('taskbarPosition: opaque top bar fixture available', !!primaryWindow);
        if (primaryWindow)
            await checkOpaqueBarRestyles(primaryWindow, extension._features.get('status-bar'), check);
        for (const edge of ['left', 'right', 'bottom']) {
            const oldBars = feature._bars;
            settings.set_string('taskbar-position', edge);
            await waitFor(`${edge} rebuild`, () => feature._bars !== oldBars && feature._bars.every(bar => bar._edgeName === edge));
            await waitFor(`${edge} bar content settled`, () => !feature._deskPillIdle && feature._bars.every(bar =>
                bar.buttons.has(fixtureId) && !bar.deskSlot.visible &&
                [...bar.buttons.values()].every(button => !button._slotAnimating) &&
                [bar._dividerA, bar._dividerB].every(slot => !slot.get_transition(bar._length)) &&
                !bar._appsLater && !bar._overflowLater && bar.row.has_allocation() &&
                bar.row.get_parent().has_allocation()));
            await paintFrame();
            const monitors = Main.layoutManager.monitors;
            check(`taskbarPosition: ${edge} one bar per monitor`, feature._bars.length === monitors.length &&
                new Set(feature._bars.map(bar => bar.monitorIndex)).size === monitors.length);
            for (const bar of feature._bars) {
                const monitor = monitors[bar.monitorIndex];
                const expected = expectedBar(monitor, edge);
                check(`taskbarPosition: ${edge} monitor ${monitor.index} resting rect`, same(rect(bar), expected),
                    {actual: rect(bar), expected});
                const panel = Main.layoutManager.panelBox;
                const area = Main.layoutManager.getWorkAreaForMonitor(monitor.index);
                if (edge !== 'bottom') {
                    check(`taskbarPosition: ${edge} monitor ${monitor.index} above panel, below shield`,
                        above(bar, panel) && above(Main.layoutManager.screenShieldGroup, bar));
                    const secondary = [...extension._features.get('secondary-top-bar')?._bars ?? []]
                        .find(([other]) => other.index === monitor.index)?.[1];
                    check(`taskbarPosition: ${edge} monitor ${monitor.index} top strut unchanged`,
                        near(area.y, monitor.index === Main.layoutManager.primaryIndex && panel.visible
                            ? panel.y + panel.height : secondary ? secondary.y + secondary.height : monitor.y),
                        {area: area.y, secondary: secondary && [secondary.y, secondary.height]});
                    checkSideTaskbarLayout(bar, scale, check, `taskbarPosition: ${edge} monitor ${monitor.index}`);
                }
                const interior = monitors.some(other => other.index !== monitor.index && (edge === 'bottom'
                    ? near(other.y, monitor.y + monitor.height) && other.x < monitor.x + monitor.width && other.x + other.width > monitor.x
                    : other.y < monitor.y + monitor.height && other.y + other.height > monitor.y &&
                        (edge === 'left' ? near(other.x + other.width, monitor.x) : near(other.x, monitor.x + monitor.width))));
                const reserved = edge === 'bottom' ? area.y + area.height <= expected.y + 1
                    : edge === 'left' ? near(area.x, expected.x + expected.width) : near(area.x + area.width, expected.x);
                log(`taskbarPosition: ${edge} monitor=${monitor.index} workArea=${JSON.stringify({x: area.x, y: area.y, width: area.width, height: area.height})}`);
                if (interior && !reserved)
                    log(`taskbarPosition: INFO interior-edge-no-strut edge=${edge} monitor=${monitor.index}; crossing the reveal strip from its neighbor may reveal an autohidden bar`);
                else
                    check(`taskbarPosition: ${edge} monitor ${monitor.index} strut`, reserved);
                check(`taskbarPosition: ${edge} monitor ${monitor.index} chrome strut registration`,
                    Main.layoutManager._trackedActors.some(data => data.actor === bar && data.affectsStruts));
            }
            const bar = feature._bars.find(item => item.monitorIndex === Main.layoutManager.primaryIndex);
            const monitor = monitors[bar.monitorIndex];
            const side = edge !== 'bottom';
            const paddingSide = edge === 'left' ? St.Side.LEFT : St.Side.RIGHT;
            const panelRtl = Main.panel.get_text_direction() === Clutter.TextDirection.RTL;
            const box = (edge === 'left') !== panelRtl ? Main.panel._leftBox : Main.panel._rightBox;
            const pill = rect(bar.launcher.child);
            if (side) {
                check(`taskbarPosition: ${edge} launcher slot and pill`, near(bar.launcher.width, 56 * scale) &&
                    near(bar.launcher.height, 68 * scale) && near(pill.width, 36 * scale) && near(pill.height, 62 * scale));
                const inset = box === Main.panel._rightBox && expectedTopBarHeights(monitor).compact ? 20 : 24;
                check(`taskbarPosition: ${edge} panel and edge box padding clear the rail by the specified inset`,
                    near(Main.panel.get_theme_node().get_padding(paddingSide), bar._restingRect.width + 24 * scale) &&
                    near(box.get_theme_node().get_padding(paddingSide), bar._restingRect.width + inset * scale));
                const content = rect(edge === 'left' ? box.get_first_child() : box.get_last_child());
                check(`taskbarPosition: ${edge} panel content clears rail`, edge === 'left'
                    ? content.x >= bar.x + bar.width - 1 : content.x + content.width <= bar.x + 1, content);
                const shade = extension._features.get('quick-settings')._shadeReveal;
                qs.open();
                // A visible actor can still be warming the shaded popup.
                await waitFor(`${edge} Quick Settings visible above rail`, () =>
                    qs.isOpen && qs.actor.mapped && qs.actor.has_allocation() && !shade?.running);
                await paintFrame();
                check(`taskbarPosition: ${edge} Quick Settings stacked above rail`, above(qs.actor, bar));
                qs.close();
                await waitFor(`${edge} Quick Settings finished closing`, () => !qs.actor.mapped && !shade?.running);
            } else {
                check('taskbarPosition: bottom restores panel inline styles', paddingRestored());
            }
            const line = rect((bar._dividerB[bar._length] > 0 ? bar._dividerB : bar._dividerA).child);
            check(`taskbarPosition: ${edge} divider`, near(line.width, (side ? 21 : 3) * scale) && near(line.height, (side ? 3 : 21) * scale));
            const icons = [...bar.buttons.values()].filter(button => !button._overflowed);
            for (const button of icons)
                check(`taskbarPosition: ${edge} icon ${button.app.get_id()} size`, near(button.width, 48 * scale) && near(button.height, 48 * scale));
            if (icons.length > 1) {
                // Neighbors 64 apart; the pinned/running divider adds one 32 slot.
                const starts = icons.map(button => rect(button)[side ? 'y' : 'x']).sort((a, b) => a - b);
                const gaps = starts.slice(1).map((value, index) => value - starts[index]);
                check(`taskbarPosition: ${edge} icon pitch`, gaps.some(gap => near(gap, 64 * scale)) &&
                    gaps.every(gap => near(gap, 64 * scale) || near(gap, 96 * scale)), {gaps}, true);
            }
            const running = icons.find(button => button._indicator.visible);
            if (!running) {
                log(`taskbarPosition: INFO no running indicator fixture edge=${edge}; checking themed geometry`);
                const node = icons[0]._indicator.get_theme_node();
                check(`taskbarPosition: ${edge} idle indicator dimensions`,
                    near(node.get_width(), (side ? 2 : 12) * scale) && near(node.get_height(), (side ? 12 : 2) * scale));
            }
            if (running) {
                const indicator = rect(running._indicator), icon = rect(running);
                check(`taskbarPosition: ${edge} indicator size/edge`, side
                    ? near(indicator.width, 2 * scale) && near(indicator.height, 12 * scale) &&
                        near(indicator.y + indicator.height / 2, icon.y + icon.height / 2) &&
                        (edge === 'left' ? indicator.x < icon.x : indicator.x >= icon.x + icon.width)
                    : near(indicator.width, 12 * scale) && near(indicator.height, 2 * scale));
            }
            const divider = bar._dividerWidth(0);
            const area = Main.layoutManager.getWorkAreaForMonitor(bar.monitorIndex);
            const length = side ? bar.height : Math.min(monitor.width, area.width);
            const capacity = Math.max(1, Math.floor((length / scale -
                (side ? 8 + 73 : 76) - (bar.phoneSlot.visible ? 64 : 0) - divider) / 64));
            const actualCapacity = bar._rowCapacity(divider);
            check(`taskbarPosition: ${edge} overflow capacity`, actualCapacity === capacity, {capacity, actualCapacity});
            const expectedVisible = bar._orderedApps.length > capacity ? Math.max(0, capacity - 1) : bar._orderedApps.length;
            check(`taskbarPosition: ${edge} overflow visibility`, icons.length === expectedVisible &&
                bar._hiddenApps.length === bar._orderedApps.length - expectedVisible,
            {icons: icons.length, expectedVisible, ordered: bar._orderedApps.length, hidden: bar._hiddenApps.length,
                removing: bar._removingButtons?.size, drop: !!bar._dropSlot, capacity});
            const expectedSide = edge === 'left' ? St.Side.LEFT : edge === 'right' ? St.Side.RIGHT : St.Side.BOTTOM;
            const button = bar.buttons.get(fixtureId);
            button.popupMenu();
            check(`taskbarPosition: ${edge} app menu side`, button._menu._boxPointer._arrowSide === expectedSide);
            feature.closeMenus();
            await waitFor(`${edge} app menu finished closing`, () => !button._menu.actor.visible);
            bar.popupMenu(side ? bar.y + bar.height / 2 : bar.x + bar.width / 2);
            check(`taskbarPosition: ${edge} bar menu side`, bar._menu._boxPointer._arrowSide === expectedSide);
            feature.closeMenus();
            await waitFor(`${edge} bar menu finished closing`, () => !bar._menu.actor.visible);
            if (mode === 'shots')
                await shot(`taskbar-${edge}`, global.stage, 0);
            await taskbarHover(feature, button, move, check, `taskbarPosition: ${edge} tooltip`);
            const tooltip = rect(feature._tooltip);
            check(`taskbarPosition: ${edge} tooltip side`, side
                ? edge === 'left' ? tooltip.x >= bar.x + bar.width : tooltip.x + tooltip.width <= bar.x
                : tooltip.y + tooltip.height <= bar.y);
            check(`taskbarPosition: ${edge} tooltip clamped`, tooltip.y >= area.y && tooltip.y + tooltip.height <= area.y + area.height);
            check(`taskbarPosition: ${edge} tooltip arrow gap`, feature._tooltipEdge === edge && near(side
                ? edge === 'left' ? tooltip.x - bar.x - bar.width : bar.x - tooltip.x - tooltip.width
                : bar.y - tooltip.y - tooltip.height, 4 * scale));
            if (mode === 'shots')
                await shot(`taskbar-${edge}-tooltip`, global.stage, 0);
            await move(monitor.x + monitor.width / 2, monitor.y + 80 * scale);
            feature.hideTooltip();
            await waitFor(`${edge} overflow cluster allocated`, () => bar._overflow._hasValidAllocation &&
                bar._hiddenApps.length >= 4 && bar._overflow._minis.length === 4);
            const overflow = bar._overflow;
            check(`taskbarPosition: ${edge} overflow slot at row end`, bar.row.get_last_child() === bar._overflowSlot &&
                near(overflow.width, 48 * scale) && near(overflow.height, 48 * scale) &&
                near(bar._overflowSlot[bar._length], 64 * scale));
            const rtl = overflow.get_text_direction() === Clutter.TextDirection.RTL;
            const cluster = [[1, -1], [-1, -1], [-1, 1], [1, 1]];
            check(`taskbarPosition: ${edge} overflow first four mini positions`, overflow._minis.every((mini, i) =>
                mini.app === bar._hiddenApps[i] && near(mini.icon.width, 19.75424 * scale) &&
                near(mini.icon.translation_x, cluster[i][0] * 6.31488 * scale * (rtl ? -1 : 1)) &&
                near(mini.icon.translation_y, cluster[i][1] * 6.31488 * scale) && mini.icon.scale_x === 1));
            await taskbarHover(feature, overflow, move, check, `taskbarPosition: ${edge} More apps tooltip`);
            feature.hideTooltip();
            if (mode === 'shots')
                await shot(`taskbar-${edge}-overflow`, global.stage, 0);
            bar._openOverflow();
            await waitFor(`${edge} overflow open and active at rest`, () => bar._overflowMenu?.isOpen &&
                overflow._active && overflow._progress === 1 && !overflow._timeline &&
                [...bar._overflowButtons.values()].every(item => item.mapped));
            const popupRect = rect(bar._overflowMenu.box);
            check(`taskbarPosition: ${edge} overflow popup side and clamp`,
                bar._overflowMenu._boxPointer._arrowSide === expectedSide && (side
                    ? popupRect.y >= area.y - 1 && popupRect.y + popupRect.height <= area.y + area.height + 1
                    : popupRect.x >= area.x - 1 && popupRect.x + popupRect.width <= area.x + area.width + 1));
            const perLine = Math.max(1, Math.min(bar._hiddenApps.length,
                Math.floor((Math.min(monitor[bar._length], area[bar._length]) / scale - 32) / 56)));
            const items = bar._hiddenApps.map(app => bar._overflowButtons.get(app.get_id()));
            check(`taskbarPosition: ${edge} overflow popup orientation/order`, items.every((item, i) => {
                const meta = bar._overflowGrid.layout_manager.get_child_meta(bar._overflowGrid, item.get_parent());
                return item.app === bar._hiddenApps[i] && near(item.width, 48 * scale) && near(item.height, 48 * scale) &&
                    meta.left_attach === (side ? Math.floor(i / perLine) : i % perLine) &&
                    meta.top_attach === (side ? i % perLine : Math.floor(i / perLine));
            }));
            check(`taskbarPosition: ${edge} overflow popup 8dp item gap`, items.slice(1).every((item, index) => {
                if ((index + 1) % perLine === 0)
                    return true;
                const previous = rect(items[index]), current = rect(item);
                return near(Math.abs(current[side ? 'y' : 'x'] - previous[side ? 'y' : 'x']), 56 * scale);
            }));
            const popupNode = bar._overflowMenu.box.get_theme_node();
            check(`taskbarPosition: ${edge} overflow popup 8dp padding`, [St.Side.TOP, St.Side.BOTTOM, St.Side.LEFT, St.Side.RIGHT]
                .every(value => near(popupNode.get_padding(value), 8 * scale)));
            check(`taskbarPosition: ${edge} collapsed mini icons`, overflow._minis.every(mini =>
                mini.icon.translation_x === 0 && mini.icon.translation_y === 0 &&
                near(mini.icon.scale_x, 16.7992 / 19.75424)));
            if (mode === 'shots')
                await shot(`taskbar-${edge}-overflow-open`, global.stage, 0);
            bar._openOverflow();
            await waitFor(`${edge} overflow inactive at rest after close`, () => !bar._overflowMenu.isOpen &&
                !overflow._active && overflow._progress === 0 && !overflow._timeline);
            move(monitor.x + monitor.width / 2, monitor.y + 80 * scale);
            feature.hideTooltip();
            const frames = [];
            paintId = global.stage.connect('after-paint', () => frames.push({x: drawer._sheetMotion.translation_x,
                y: drawer._sheetMotion.translation_y, progress: drawer._openProgress, warm: drawer._warmTranslation !== null}));
            bar.launcher.emit('clicked', Clutter.BUTTON_PRIMARY);
            await waitFor(`${edge} drawer fully open`, () => drawer.isOpen && !drawer.isAnimating && drawer._openProgress === 1, 10000);
            global.stage.disconnect(paintId);
            paintId = 0;
            const sheet = drawer._sheetRect;
            const expectedHeight = Math.floor(Math.min(800 * scale, monitor.height * 3 / 4,
                side ? area.height - 16 * scale : monitor.y + monitor.height - 64 * scale - area.y - 8 * scale));
            check(`taskbarPosition: ${edge} drawer rect`, near(sheet.width, 672 * scale) && near(sheet.height, expectedHeight) &&
                (side ? near(sheet.y, area.y + 8 * scale) &&
                    near(edge === 'left' ? sheet.x - bar.x - bar.width : bar.x - sheet.x - sheet.width, 8 * scale)
                    : near(sheet.x + sheet.width / 2, monitor.x + monitor.width / 2) && near(sheet.y + sheet.height, bar.y - 8 * scale)));
            const moving = frames.filter(frame => !frame.warm && frame.progress > 0 && frame.progress < 1);
            const first = moving[0];
            check(`taskbarPosition: ${edge} first moving frame starts at bar side`, !!first && first.progress < 0.25 &&
                (side ? (edge === 'left' ? first.x < 0 : first.x > 0) : first.y > 0), first);
            check(`taskbarPosition: ${edge} drawer motion axis`, moving.length > 0 && moving.every(frame => side ? frame.y === 0 : frame.x === 0));
            const scrim = rect(drawer._scrim);
            check(`taskbarPosition: ${edge} scrim excludes bar`, side
                ? near(scrim.y, monitor.y) && near(scrim.height, monitor.height) &&
                    (edge === 'left' ? near(scrim.x, bar.x + bar.width) : near(scrim.x + scrim.width, bar.x))
                : near(scrim.y + scrim.height, bar.y));
            if (side) {
                const [x, y, width, height] = drawer._sheetClip.get_clip();
                check(`taskbarPosition: ${edge} moving clip excludes bar`, near(y, monitor.y) && near(height, monitor.height) &&
                    (edge === 'left' ? near(x, bar.x + bar.width) : near(x + width, bar.x)));
                check(`taskbarPosition: ${edge} close drag band height`, near(drawer._handleBand.height, 40 * scale));
            }
            if (mode === 'shots')
                await shot(`taskbar-${edge}-drawer`, global.stage, 0);
            drawer.close();
            await waitFor(`${edge} drawer closed`, () => !drawer._actor.visible && !drawer.isAnimating);
            if (!side) {
                check('taskbarPosition: bottom bar baseline restored', feature._bars.every((item, index) => same(rect(item), baseline[index])));
                check('taskbarPosition: bottom launcher baseline restored', same(rect(feature._bars[0].launcher), baselineLauncher));
            } else {
                if (mode === 'shots') {
                    await cornerShots(edge, true);
                    settings.set_boolean('taskbar-centered', false);
                    await waitFor(`${edge} start-aligned corner screenshot rail`, () => feature._bars.every(rail =>
                        !rail._centered && rail.launcher.has_allocation() && !rail._alignmentFrom && !rail._alignmentTimeline));
                    await cornerShots(edge, false);
                    settings.set_boolean('taskbar-centered', true);
                }
                const oldBars = feature._bars;
                settings.set_boolean('taskbar-always-show', false);
                await waitFor(`${edge} autohide rebuild`, () => feature._bars !== oldBars && feature._bars.every(item => item._edge));
                for (const rail of feature._bars) {
                    const monitor = monitors[rail.monitorIndex];
                    const strip = rail._edge;
                    check(`taskbarPosition: ${edge} monitor ${monitor.index} full-height reveal strip above panel`,
                        near(strip.y, monitor.y) && near(strip.height, monitor.height) && near(strip.width, 1) &&
                        near(strip.x, edge === 'left' ? monitor.x : monitor.x + monitor.width - 1) &&
                        above(strip, Main.layoutManager.panelBox) && above(Main.layoutManager.screenShieldGroup, strip));
                    rail._setShown(false, false);
                }
                const primaryRail = feature._bars.find(item => item.monitorIndex === bar.monitorIndex);
                const inset = box === Main.panel._rightBox && expectedTopBarHeights(monitor).compact ? 20 : 24;
                check(`taskbarPosition: ${edge} autohide retains panel and edge box padding`,
                    near(Main.panel.get_theme_node().get_padding(paddingSide), primaryRail._restingRect.width + 24 * scale) &&
                    near(box.get_theme_node().get_padding(paddingSide), primaryRail._restingRect.width + inset * scale));
                restoreFeatures = disableFeatures(ext, ['taskbar']);
                await waitFor(`${edge} taskbar disabled`, () => !extension._features.has('taskbar'));
                check(`taskbarPosition: ${edge} disable restores panel inline styles`, paddingRestored());
                settings.set_boolean('taskbar-always-show', true);
                await restoreFeatures();
                restoreFeatures = null;
                await featureReady(ext, 'taskbar');
                await featureReady(ext, 'app-drawer');
                feature = extension._features.get('taskbar');
                drawer = extension._features.get('app-drawer');
                await waitFor(`${edge} re-enabled bars shown`, () => feature._bars.every(item => item.visible && !item._hidden));
            }
        }
        const errors = shellErrorsMatching(errorOffset, /JS ERROR|CRITICAL|-nan|Can't update stage views/);
        check('taskbarPosition: no new runtime errors', errors.length === 0, errors);
    } finally {
        await restoreFeatures?.().catch(error => check('features come back after the step', false, [String(error)]));
        if (paintId)
            global.stage.disconnect(paintId);
        drawer?.close(false);
        feature?.closeMenus();
        feature?.hideTooltip();
        settings.set_string('taskbar-position', 'bottom');
        for (const window of windows)
            window.delete(global.get_current_time());
        for (const process of children) {
            try { process.force_exit(); } catch (_) { /* Already exited. */ }
        }
        if (savedFavorites)
            global.settings.set_value('favorite-apps', savedFavorites);
        else
            global.settings.reset('favorite-apps');
        for (const file of files)
            file.delete(null);
        try {
            await desks.restore();
        } finally {
            extension.disable();
            if (descriptor)
                Object.defineProperty(extension, 'getSettings', descriptor);
            else
                delete extension.getSettings;
            extension.enable();
        }
        await featureReady(ext, 'taskbar');
        await featureReady(ext, 'app-drawer');
    }
}

async function taskbarAlignment(ext, check) {
    if (!['keyfile', 'memory'].includes(GLib.getenv('GSETTINGS_BACKEND')))
        throw new Error('taskbarAlignment requires isolated settings');
    const settings = ext.stateObj._settings;
    const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const motion = new Gio.Settings({schema_id: 'org.gnome.desktop.a11y.interface'});
    const layout = Main.layoutManager;
    await motionPreferenceSettled(ext);
    const saved = ['taskbar-always-show', 'taskbar-position', 'taskbar-centered']
        .map(key => [settings, key, settings.get_user_value(key)]);
    saved.push([global.settings, 'favorite-apps', global.settings.get_user_value('favorite-apps')]);
    saved.push([desktop, 'enable-animations', desktop.get_user_value('enable-animations')],
        [motion, 'reduced-motion', motion.get_user_value('reduced-motion')]);
    const system = Shell.AppSystem.get_default();
    const app = system.get_installed().find(info => info.should_show() && system.lookup_app(info.get_id()));
    if (!app)
        throw new Error('taskbarAlignment needs a pinnable app');
    const appId = app.get_id();
    const near = (actual, expected) => Math.abs(actual - expected) <= 1;
    const waitFor = async (name, predicate, timeout = 6000, describe) => {
        const ready = await poll(predicate, timeout, 20);
        check(`taskbarAlignment: ${name}`, ready, ready ? undefined : describe?.());
        if (!ready)
            throw new Error(`taskbarAlignment timed out: ${name}`);
    };
    let feature, drawer;
    try {
        Main.overview.hide();
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const lead = 8 * scale;
        const requestedScale = Number(GLib.getenv('PROBE_SCALE') || 1);
        const monitorScale = global.display.get_monitor_scale(layout.primaryIndex);
        check('taskbarAlignment: requested monitor and St scales', Math.abs(monitorScale - requestedScale) < 0.01 &&
            scale === (requestedScale === 2 ? 2 : 1), {monitorScale, scale});
        const errorOffset = shellLogOffset();
        settings.set_boolean('taskbar-always-show', true);
        settings.set_boolean('taskbar-centered', true);
        global.settings.set_strv('favorite-apps', [appId]);
        feature = await featureReady(ext, 'taskbar');
        drawer = await featureReady(ext, 'app-drawer');
        drawer.close(false);
        await taskbarInputReady(check, 'taskbarAlignment');
        await motionPreferenceSettled(ext);
        motion.set_string('reduced-motion', 'no-preference');
        const animation = St.Settings.get();
        const setAnimations = async enabled => {
            desktop.set_boolean('enable-animations', enabled);
            await waitFor(`animations ${enabled ? 'on' : 'off'}`, () =>
                animation.enable_animations === enabled && animation.reducedMotion !== St.ReducedMotion.REDUCE);
        };

        const barsAt = async (edge, centered, previous = []) => {
            // The alignment timeline starts in allocation. Drive a frame after
            // the setting change before polling the replacement bars.
            await paintFrame();
            const busy = bar => ({
                apps: !!bar._appsLater || [...bar.buttons.values()].some(item => item._slotAnimating),
                dividers: [bar._dividerA, bar._dividerB].some(slot => slot.get_transition(bar._length)),
                overflow: !!bar._overflowLater,
                alignment: !!(bar._alignmentFrom || bar._alignmentTimeline),
            });
            const allocated = actor => !!actor?.mapped && actor.has_allocation();
            await waitFor(`${edge} ${centered ? 'centered' : 'start-aligned'} bars settled`, () =>
                !feature._rebuilding && !feature._rebuildLater && !feature._pending && !feature._panelInsetId &&
                feature._bars.length === layout.monitors.length && feature._bars.every(bar =>
                    !previous.includes(bar) && bar._edgeName === edge && bar._centered === centered &&
                    [bar, bar.launcher, bar.row, bar._menuAnchor, bar.buttons.get(appId)].every(allocated) &&
                    !Object.values(busy(bar)).some(Boolean)), 6000, () => ({
                expectedBars: layout.monitors.length,
                rebuild: !!(feature._rebuilding || feature._rebuildLater),
                pendingApps: !!feature._pending,
                panelInset: !!feature._panelInsetId,
                bars: feature._bars.map(bar => ({
                    monitor: bar.monitorIndex, edge: bar._edgeName, centered: bar._centered,
                    previous: previous.includes(bar), bar: allocated(bar), launcher: allocated(bar.launcher),
                    row: allocated(bar.row), anchor: allocated(bar._menuAnchor), app: allocated(bar.buttons.get(appId)),
                    ...busy(bar),
                })),
            }));
            return feature._bars;
        };
        const checkDrawer = async (bar, centered) => {
            const edge = bar._edgeName;
            const alignment = centered ? 'centered' : 'start-aligned';
            const name = edge === 'bottom' ? alignment : `${edge} ${alignment}`;
            bar.launcher.emit('clicked', Clutter.BUTTON_PRIMARY);
            await waitFor(`${name} drawer open`, () =>
                drawer.isOpen && !drawer.isAnimating && drawer._openProgress === 1 &&
                !drawer._layoutId && drawer._panel.has_allocation(), 10000);
            const bounds = allocatedBounds(drawer._panel);
            if (edge === 'bottom') {
                const monitor = layout.monitors[bar.monitorIndex];
                const rtl = bar.get_text_direction() === Clutter.TextDirection.RTL;
                const expected = centered ? monitor.x + (monitor.width - bounds.width) / 2 :
                    rtl ? monitor.x + monitor.width - lead - bounds.width : monitor.x + lead;
                check(`taskbarAlignment: ${name} drawer x`, near(bounds.x, expected), {x: bounds.x, expected});
            } else {
                const area = layout.getWorkAreaForMonitor(bar.monitorIndex);
                const expectedY = area.y + lead;
                check(`taskbarAlignment: ${name} drawer y`, near(bounds.y, expectedY), {y: bounds.y, expected: expectedY});
                const rect = bar._restingRect;
                const x = edge === 'left' ? bounds.x : bounds.right;
                const expectedX = edge === 'left' ? rect.x + rect.width + lead : rect.x - lead;
                check(`taskbarAlignment: ${name} drawer x`, near(x, expectedX), {x, expected: expectedX});
            }
            if (!centered && GLib.getenv('PROBE_MODE') === 'shots')
                await shot(edge === 'bottom' ? 'taskbar-rev4-drawer' : `taskbar-rev8-${edge}-drawer`, global.stage, 0);
            drawer.close(false);
        };

        const startPosition = (bar, axis) => {
            const monitor = layout.monitors[bar.monitorIndex];
            if (axis === 'x' && bar.get_text_direction() === Clutter.TextDirection.RTL)
                return monitor.x + monitor.width - lead - bar.launcher.allocation.get_width() + bar._content.translation_x;
            return monitor[axis] + lead + (bar._side ? bar.launcher.allocation.get_height() : 0) +
                bar._content[`translation_${axis}`];
        };
        const motionActor = bar => bar._side ? bar.row : bar.launcher;
        const positions = (bars, axis) =>
            new Map(bars.map(bar => [bar.monitorIndex, allocatedBounds(motionActor(bar))[axis]]));
        const toggle = async (edge, centered, previous, destination, action, animate) => {
            const axis = edge === 'bottom' ? 'x' : 'y';
            const before = positions(previous, axis);
            const samples = new Map(previous.map(bar => [bar.monitorIndex, []]));
            const timelines = new Map();
            const started = GLib.get_monotonic_time();
            const paintId = global.stage.connect('after-paint', (_stage, view) => {
                for (const bar of feature._bars) {
                    const frames = samples.get(bar.monitorIndex);
                    if (!frames || previous.includes(bar) || bar._centered !== centered ||
                        !paintsActor(motionActor(bar)) || !bar.peek_stage_views().includes(view))
                        continue;
                    const timeline = bar._alignmentTimeline;
                    if (timeline && !timelines.has(bar.monitorIndex)) {
                        const timing = {timeline, completedAt: null};
                        timing.signal = timeline.connect('new-frame', (_timeline, elapsed) => {
                            if (elapsed >= timeline.duration)
                                timing.completedAt = elapsed;
                        });
                        timelines.set(bar.monitorIndex, timing);
                    }
                    const launcherLead = bar._side ? allocatedBounds(bar.launcher).y - allocatedBounds(bar).y -
                        bar._content.translation_y : null;
                    frames.push({position: allocatedBounds(motionActor(bar))[axis], launcherLead,
                        ms: (GLib.get_monotonic_time() - started) / 1000});
                }
            });
            let bars;
            try {
                action();
                bars = await barsAt(edge, centered, previous);
                await paintFrame();
            } finally {
                global.stage.disconnect(paintId);
                for (const {timeline, signal} of timelines.values())
                    timeline.disconnect(signal);
            }
            for (const bar of bars) {
                const frames = samples.get(bar.monitorIndex);
                const name = `taskbarAlignment: ${edge} monitor ${bar.monitorIndex} ${centered ? 'to center' : 'to start'}`;
                const target = destination?.get(bar.monitorIndex) ?? startPosition(bar, axis);
                const origin = before.get(bar.monitorIndex);
                if (bar._side) {
                    check(`${name} launcher stays at 8dp during the slide`, frames.length > 0 &&
                        frames.every(frame => near(frame.launcherLead, lead)), frames);
                }
                if (animate && Math.abs(target - origin) > 2) {
                    const direction = Math.sign(target - origin);
                    // The last few frames can share a coordinate at whole-pixel precision.
                    const moves = frames.filter((frame, i) => i === 0 || frame.position !== frames[i - 1].position);
                    const last = moves.at(-1);
                    // A frame clock can paint the final coordinate after the
                    // timeline ends, especially on a busy second stage view.
                    const completedAt = timelines.get(bar.monitorIndex)?.completedAt;
                    check(`${name} slides monotonically in 300–700 ms`, moves.length >= 3 &&
                        Math.abs(moves[0].position - origin) <= 2 &&
                        moves.slice(1).every((frame, i) => direction * (frame.position - moves[i].position) > 0) &&
                        near(last.position, target) && completedAt >= 300 && completedAt <= 700,
                    {origin, target, completedAt, moves});
                } else {
                    check(`${name} paints at the destination without a slide`, frames.length > 0 &&
                        frames.every(frame => near(frame.position, target)), {origin, target, frames});
                }
            }
            return bars;
        };

        const getPrimaryBar = bars => bars.find(bar => bar.monitorIndex === layout.primaryIndex);
        await setAnimations(true);
        for (const edge of ['bottom', 'left', 'right']) {
            const axis = edge === 'bottom' ? 'x' : 'y';
            settings.set_string('taskbar-position', edge);
            const centeredBars = await barsAt(edge, true);
            const baseline = positions(centeredBars, axis);

            const startBars = await toggle(edge, false, centeredBars, null,
                () => settings.set_boolean('taskbar-centered', false), true);
            for (const bar of startBars) {
                const name = `taskbarAlignment: ${edge} monitor ${bar.monitorIndex}`;
                if (bar._side) {
                    checkSideTaskbarLayout(bar, scale, check, `${name} start-aligned`);
                } else {
                    const actual = allocatedBounds(bar.launcher)[axis];
                    const expected = startPosition(bar, axis);
                    check(`${name} launcher ${axis}`, near(actual, expected), {actual, expected});
                }
                const button = bar.row.get_children().find(slot => slot.visible && slot.child?.app)?.child;
                const bounds = button && bar.iconGeometry(button);
                const geometry = bounds && {x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height};
                const rect = button && allocatedBounds(button);
                check(`${name} first app icon geometry`, !!geometry &&
                    ['x', 'y', 'width', 'height'].every(key => near(geometry[key], rect[key])), {geometry, rect});
            }
            const bar = getPrimaryBar(startBars);
            await checkDrawer(bar, false);

            bar.popupMenu(layout.primaryMonitor[axis] + 24 * scale);
            await waitFor(`${edge} bar menu open`, () => bar._menu?.isOpen &&
                bar._menu.actor.mapped && bar._menu.actor.opacity === 255);
            if (edge !== 'bottom') {
                const deskItems = [bar._deskAlwaysShowItem, bar._deskShowNameItem].filter(item => item?.visible);
                const switches = bar._menu._getMenuItems().filter(item => item.visible && !deskItems.includes(item) &&
                    item instanceof PopupMenu.PopupSwitchMenuItem);
                const cards = bar._menu._boxPointer.bin.get_child()?._shadows.actors ?? [];
                const corners = [St.Corner.TOPLEFT, St.Corner.TOPRIGHT, St.Corner.BOTTOMRIGHT, St.Corner.BOTTOMLEFT];
                const radii = item => corners.map(corner => item.get_theme_node().get_border_radius(corner) / scale).join();
                check(`taskbarAlignment: ${edge} menu has a 52px two-row switch card`,
                    switches.length === 2 && !bar._windowTitlesItem && !bar._deskShowNameItem && switches[0] === bar._alwaysShowItem &&
                    switches[1] === bar._centeredItem && switches.every(item => item.height === 52 * scale) &&
                    radii(switches[0]) === '24,24,4,4' && radii(switches[1]) === '4,4,24,24' &&
                    cards.length === (deskItems.length ? 3 : 2), {cards: cards.length, deskItems: deskItems.length});
            }
            const rebuiltBars = await toggle(edge, true, startBars, baseline, () => bar._centeredItem.toggle(), true);
            check(`taskbarAlignment: ${edge} menu switch writes the key`, settings.get_boolean('taskbar-centered'));
            for (const rebuilt of rebuiltBars) {
                const name = `taskbarAlignment: ${edge} monitor ${rebuilt.monitorIndex}`;
                if (rebuilt._side)
                    checkSideTaskbarLayout(rebuilt, scale, check, `${name} centered`);
                const actual = allocatedBounds(motionActor(rebuilt))[axis];
                const expected = baseline.get(rebuilt.monitorIndex);
                check(`${name} ${rebuilt._side ? 'group' : 'launcher'} returns to center`,
                    near(actual, expected), {actual, expected});
            }
            await checkDrawer(getPrimaryBar(rebuiltBars), true);
        }
        await setAnimations(false);
        for (const edge of ['bottom', 'left', 'right']) {
            const axis = edge === 'bottom' ? 'x' : 'y';
            settings.set_string('taskbar-position', edge);
            const centeredBars = await barsAt(edge, true);
            const baseline = positions(centeredBars, axis);
            const startBars = await toggle(edge, false, centeredBars, null,
                () => settings.set_boolean('taskbar-centered', false), false);
            await toggle(edge, true, startBars, baseline, () => settings.set_boolean('taskbar-centered', true), false);
        }
        const errors = shellErrorsMatching(errorOffset, /JS ERROR|CRITICAL|-nan|Can't update stage views/);
        check('taskbarAlignment: no new runtime errors', !errors.length, errors);
    } finally {
        try {
            drawer?.close(false);
            feature?.closeMenus();
        } finally {
            await motionPreferenceSettled(ext);
            for (const [object, key, value] of saved) {
                if (value)
                    object.set_value(key, value);
                else
                    object.reset(key);
            }
            await waitFor('restored settings settle', () => {
                const taskbar = ext.stateObj._features.get('taskbar');
                return !taskbar?._rebuildLater && !taskbar?._pending && !taskbar?._panelInsetId;
            });
        }
    }
}

export {taskbarAlignment, taskbarPosition};
