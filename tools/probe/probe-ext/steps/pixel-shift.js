import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {
    allocatedBounds,
    featureReady,
    log,
    paintFrame,
    paintsActor,
    poll,
    probeDesktop,
    probeScale,
    shellErrorsMatching,
    shellLogOffset,
} from '../common.js';

// Spec 76. Run with PROBE_STEPS=pixelShift and PROBE_SCALE=1, 2, or 1.6666667 (MONITOR=2560x1600).
async function pixelShift(ext, check) {
    if (GLib.getenv('GSETTINGS_BACKEND') !== 'keyfile')
        throw new Error('Pixel shift needs the isolated probe settings backend');
    const {_settings: settings, _features: features} = ext.stateObj;
    const key = 'burn-in-shift-enabled';
    const saved = settings.get_user_value(key);
    const requestedScale = Number(GLib.getenv('PROBE_SCALE') || 1);
    const layoutMode = Number.isInteger(requestedScale) && requestedScale > 1 ? 2 : null;
    const restoreScale = await probeScale(check, requestedScale, false, layoutMode);
    const theme = St.ThemeContext.get_for_stage(global.stage);
    const {panel} = Main;
    const {activities, dateMenu, quickSettings} = panel.statusArea;
    const errors = /JS ERROR|CRITICAL|Can't update stage views/;
    let feature, originalDetection, originalNow, menu, pointer;
    try {
        const expectedScale = layoutMode ? requestedScale : 1;
        check('pixel shift: requested UI scale is active', await poll(() => theme.scale_factor === expectedScale, 3000));
        const primary = Main.layoutManager.primaryMonitor;
        const monitor = primary.index;
        const monitorScale = global.display.get_monitor_scale(monitor);
        const scaleMatches = Math.abs(monitorScale - requestedScale) < 0.01;
        check('pixel shift: requested monitor scale is active', scaleMatches, {requestedScale, monitorScale});
        if (!scaleMatches)
            return;

        await paintFrame();
        // First opens log allocation diagnostics on master too: Quick Settings' QuickNoteToggle
        // at fractional scale (spec 76 Rev 1), and the Focus menu's switches with Large Text.
        // Rev 3 opens every panel menu, so warm them all before counting Shell errors.
        const warmMenus = new Set([quickSettings.menu, dateMenu.menu]);
        for (const candidate of panel.menuManager._menus ?? []) {
            if (!(candidate instanceof PopupMenu.PopupDummyMenu) && candidate.sourceActor?.mapped)
                warmMenus.add(candidate);
        }
        for (const warmMenu of warmMenus) {
            warmMenu.open({animate: false});
            await paintFrame();
            warmMenu.close({animate: false});
            await paintFrame();
        }
        const errorOffset = shellLogOffset();
        const workArea = () => {
            const rect = Main.layoutManager.getWorkAreaForMonitor(monitor);
            return [rect.x, rect.y, rect.width, rect.height].join(',');
        };
        const scale = theme.scale_factor;
        settings.set_boolean(key, true);
        await featureReady(ext, 'burn-in-shift');
        await probeDesktop(ext, check, 'pixel shift');
        feature = features.get('burn-in-shift');
        const desktop = features.get('desktop');
        const barForMonitor = () => features.get('taskbar')._bars.find(candidate =>
            candidate._monitor === Main.layoutManager.primaryMonitor);
        check('pixel shift: desktop and taskbar have settled', await poll(() => barForMonitor()?.mapped &&
            desktop._layer.mapped && desktop._areaMonitor === Main.layoutManager.primaryMonitor, 3000));
        await paintFrame();
        const bar = barForMonitor();
        const grid = desktop._layer;
        const boxes = [panel._leftBox, panel._centerBox, panel._rightBox];
        const actors = [...boxes, bar._content, grid];
        const areaBefore = workArea();

        menu = new PopupMenu.PopupMenu(bar.launcher, 0.5, St.Side.BOTTOM);
        menu.addMenuItem(new PopupMenu.PopupMenuItem('Pixel shift probe'));
        Main.uiGroup.add_child(menu.actor);
        menu.open();
        await paintFrame();

        originalDetection = feature._detectOledMonitors;
        originalNow = feature._now;
        feature._detectOledMonitors = async () => new Map([[monitor, 'probe-oled']]);
        // Both axes are -2 at this instant in the cycle.
        feature._now = () => 0;
        feature._queueDetection();
        await poll(() => feature._timer !== 0, 3000);
        await paintFrame();
        const source = feature._timer;
        const context = GLib.MainContext.default();
        check(`pixel shift: content at scale ${scale}`, actors.every(actor =>
            actor.translation_x === -2 * scale && actor.translation_y === -2 * scale &&
            Number.isInteger(actor.translation_x) && Number.isInteger(actor.translation_y)));
        check('pixel shift: panel stays at rest', panel.translation_y === 0);
        check('pixel shift: struts preserve the work area', workArea() === areaBefore);
        const anchor = bar.launcher.get_transformed_extents().get_top_left();
        const extents = menu._boxPointer._sourceExtents?.get_top_left();
        check('pixel shift: BoxPointer tracks the shifted anchor', extents &&
            extents.x === anchor.x && extents.y === anchor.y);
        check('pixel shift: one-shot source is armed', source !== 0 && !!context.find_source_by_id(source));

        menu.close({animate: false});
        pointer = global.stage.context.get_backend().get_default_seat()
            .create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
        const move = async (x, y) => {
            pointer.notify_absolute_motion(GLib.get_monotonic_time(), Math.round(x), Math.round(y));
            await paintFrame();
        };
        const left = primary.x;
        const right = primary.x + primary.width - 1;
        const clickTopRow = async x => {
            await move(x, primary.y);
            const bare = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, Math.round(x), primary.y) === panel;
            pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
            pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
            return bare;
        };
        const checkCorners = async state => {
            for (const [x, button, name] of [[left, dateMenu, 'top-left opens the date menu'],
                [right, quickSettings, 'top-right opens Quick Settings']]) {
                await clickTopRow(x);
                const opened = await poll(() => button.menu.isOpen);
                button.menu.close({animate: false});
                check(`pixel shift: ${name} ${state}`, opened, {pointer: global.get_pointer().slice(0, 2)});
            }
        };
        const forceOffset = (x, y) => {
            feature._offset = [x * scale, y * scale];
            feature.syncActors();
        };
        const panelPressId = () => feature._panelPress ? GObject.signal_handler_find(panel,
            {signalId: 'button-press-event', func: feature._panelPress}) : 0;
        const shiftedPressId = panelPressId();
        await move(primary.x + primary.width / 2, primary.y + primary.height / 2);
        forceOffset(2, 2);
        await checkCorners('at (2, 2)');
        await clickTopRow(left);
        const dateOpened = await poll(() => dateMenu.menu.isOpen);
        await clickTopRow(right);
        const switched = await poll(() => quickSettings.menu.isOpen && !dateMenu.menu.isOpen);
        dateMenu.menu.close({animate: false});
        quickSettings.menu.close({animate: false});
        check('pixel shift: top-right switches from the date menu to Quick Settings at (2, 2)', dateOpened && switched);

        const clickItem = item => {
            const {x, width} = allocatedBounds(item);
            return clickTopRow(x + width / 2 - 2 * scale);
        };
        const checkItem = async (role, item) => {
            const bare = await clickItem(item);
            if (item === activities) {
                const opened = await poll(() => Main.overview.visible);
                Main.overview.hide();
                const closed = await poll(() => !Main.overview.visible && !Main.overview.animationInProgress &&
                    Main.modalCount === 0, 4000);
                check('pixel shift: top row toggles Activities', bare && opened && closed, {bare, opened, closed});
            } else {
                const opened = await poll(() => item.menu?.isOpen);
                panel.menuManager.activeMenu?.close({animate: false});
                check(`pixel shift: top row opens ${role}`, bare && opened, {bare, opened});
            }
            await paintFrame();
        };
        await paintFrame();
        const items = Object.entries(panel.statusArea).filter(([, item]) =>
            paintsActor(item) && boxes.some(box => box.contains(item)));
        const skipped = [];
        for (const [role, item] of items) {
            if (item !== activities && item.menu instanceof PopupMenu.PopupDummyMenu)
                skipped.push(role);
            else
                await checkItem(role, item);
        }
        if (skipped.length)
            log(`pixel shift: skipped action-only items ${skipped.join(', ')}`);

        const destination = items.find(([, item]) => item !== dateMenu && item.menu instanceof PopupMenu.PopupMenu);
        check('pixel shift: a second top-row menu is available', !!destination);
        if (destination) {
            const [role, item] = destination;
            await clickTopRow(left);
            const opened = await poll(() => dateMenu.menu.isOpen);
            const bare = await clickItem(item);
            const changed = await poll(() => item.menu.isOpen && !dateMenu.menu.isOpen);
            check(`pixel shift: top row switches from the date menu to ${role}`, opened && bare && changed,
                {opened, bare, changed});
            panel.menuManager.activeMenu?.close({animate: false});
        }

        const menuButton = new PanelMenu.Button(0.5, 'Pixel shift probe menu');
        const actionButton = new PanelMenu.Button(0.5, 'Pixel shift probe action', true);
        try {
            const innerButton = new St.Button({label: 'Probe', reactive: true});
            menuButton.add_child(innerButton);
            menuButton.menu.addMenuItem(new PopupMenu.PopupMenuItem('Probe item'));
            actionButton.add_child(new St.Label({text: 'Action'}));
            panel.addToStatusArea('andromeda-probe-pixel-shift-menu', menuButton, 0, 'center');
            panel.addToStatusArea('andromeda-probe-pixel-shift-action', actionButton, 1, 'center');
            let clicked = 0;
            let pressed = 0;
            innerButton.connect('clicked', (_actor, button) => {
                if (button === Clutter.BUTTON_PRIMARY && !dateMenu.menu.isOpen)
                    clicked++;
            });
            actionButton.connect('button-press-event', (_actor, event) => {
                if (event.get_button() === Clutter.BUTTON_PRIMARY && !dateMenu.menu.isOpen)
                    pressed++;
                return Clutter.EVENT_STOP;
            });
            for (const [item, name, activations] of [[innerButton, 'inner button', () => clicked],
                [actionButton, 'action-only item', () => pressed]]) {
                dateMenu.menu.open({animate: false});
                await paintFrame();
                const opened = panel.menuManager.activeMenu === dateMenu.menu;
                const bare = await clickItem(item);
                await paintFrame();
                check(`pixel shift: top row activates the ${name} with the date menu open`,
                    opened && bare && activations() === 1 && !dateMenu.menu.isOpen && !menuButton.menu.isOpen);
                panel.menuManager.activeMenu?.close({animate: false});
            }
        } finally {
            menuButton.destroy();
            actionButton.destroy();
            await paintFrame();
        }

        if (activities && !paintsActor(activities)) {
            // Rebuilding the taskbar would destroy actors this step still holds.
            const desks = settings.get_user_value('desks-enabled');
            try {
                settings.set_boolean('desks-enabled', false);
                await featureReady(ext);
                const visible = await poll(() => paintsActor(activities));
                check('pixel shift: Activities is visible with desks disabled', visible);
                if (visible) {
                    await paintFrame();
                    await checkItem('activities', activities);
                }
            } finally {
                if (desks)
                    settings.set_value('desks-enabled', desks);
                else
                    settings.reset('desks-enabled');
                await featureReady(ext);
                await paintFrame();
            }
        }

        for (const [x, y] of [[-2, 2], [0, 0]]) {
            forceOffset(x, y);
            await checkCorners(`at (${x}, ${y})`);
        }
        check('pixel shift: zero offset disconnects the panel handler', shiftedPressId !== 0 &&
            !GObject.signal_handler_is_connected(panel, shiftedPressId));

        const manager = global.workspace_manager;
        const originalDesk = manager.get_active_workspace();
        const controller = Main.wm._workspaceAnimation;
        const switchSettled = () => !controller._switchData && !Main.wm._switchInProgress;
        const animation = St.Settings.get();
        const slowdown = animation.slow_down_factor;
        const atOffset = (actor, x, y) => actor?.translation_x === x * scale && actor.translation_y === y * scale;
        let addedDesk;
        try {
            if (manager.n_workspaces === 1)
                addedDesk = manager.append_new_workspace(false, global.get_current_time());
            const target = manager.get_workspace_by_index(originalDesk.index() === 0 ? 1 : originalDesk.index() - 1);
            forceOffset(2, 2);
            animation.slow_down_factor = Math.max(2, slowdown * 2);
            target.activate(global.get_current_time());
            await poll(() => !!controller._switchData, 3000);
            const switchData = controller._switchData;
            const monitorGroup = switchData?.monitors.find(group => group.index === monitor);
            const clonesByBackground = monitorGroup?._workspaceGroups.map(group =>
                group._background.get_children().filter(actor => actor instanceof Clutter.Clone && actor.source === desktop._layer)) ?? [];
            const hasExpectedClones = clonesByBackground.length > 0 && clonesByBackground.every(clones => clones.length === 1);
            check('pixel shift: each OLED desk switch background has one desktop clone',
                hasExpectedClones, clonesByBackground.map(clones => clones.length));
            const checkSwitchClones = (x, y) => check(`pixel shift: desk switch clones match the layer at (${x}, ${y})`,
                controller._switchData === switchData && hasExpectedClones &&
                atOffset(grid, x, y) && clonesByBackground.every(([clone]) => atOffset(clone, x, y)));
            checkSwitchClones(2, 2);
            forceOffset(-2, -2);
            checkSwitchClones(-2, -2);
            forceOffset(0, 0);
            checkSwitchClones(0, 0);
            check('pixel shift: desk switch settles', await poll(switchSettled, 5000));

            forceOffset(2, 2);
            Main.overview.show();
            await poll(() => !!desktop._overviewClone, 3000);
            check('pixel shift: overview clone matches the layer at (2, 2)',
                atOffset(grid, 2, 2) && atOffset(desktop._overviewClone, 2, 2));
            forceOffset(0, 0);
            check('pixel shift: overview clone matches the layer at (0, 0)',
                atOffset(grid, 0, 0) && atOffset(desktop._overviewClone, 0, 0));
        } finally {
            animation.slow_down_factor = slowdown;
            forceOffset(0, 0);
            Main.overview.hide();
            await poll(() => !Main.overview.visible && !Main.overview.animationInProgress, 5000);
            await poll(switchSettled, 5000);
            if (manager.get_active_workspace() !== originalDesk) {
                originalDesk.activate(global.get_current_time());
                await poll(switchSettled, 5000);
            }
            if (addedDesk)
                manager.remove_workspace(addedDesk, global.get_current_time());
        }

        forceOffset(2, 2);
        const rearmedPressId = panelPressId();
        settings.set_boolean(key, false);
        await poll(() => !features.has('burn-in-shift'), 3000);
        await paintFrame();
        check('pixel shift: disabling removes the source', feature._timer === 0 && !context.find_source_by_id(source));
        check('pixel shift: disabling restores the content', actors.every(actor =>
            actor.translation_x === 0 && actor.translation_y === 0));
        check('pixel shift: disabling disconnects the panel handler', rearmedPressId !== 0 &&
            !GObject.signal_handler_is_connected(panel, rearmedPressId));
        await checkCorners('after disable');
        await paintFrame();
        check('pixel shift: no Shell errors or criticals', shellErrorsMatching(errorOffset, errors).length === 0);
    } finally {
        panel.menuManager.activeMenu?.close({animate: false});
        Main.overview.hide();
        dateMenu.menu.close({animate: false});
        quickSettings.menu.close({animate: false});
        pointer?.run_dispose();
        menu?.destroy();
        if (originalDetection) {
            feature._detectOledMonitors = originalDetection;
            feature._now = originalNow;
            if (features.get('burn-in-shift') === feature)
                feature._queueDetection();
        }
        if (saved)
            settings.set_value(key, saved);
        else
            settings.reset(key);
        await restoreScale?.();
    }
}

export {pixelShift};
