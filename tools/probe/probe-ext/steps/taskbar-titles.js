import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';
import {adjustAnimationTime} from 'resource:///org/gnome/shell/misc/animationUtils.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {
    allocatedBounds,
    bouncerKeyboardDevice,
    featureReady,
    motionPreferenceSettled,
    outputPeriodMs,
    paintFrame,
    paintsActor,
    poll,
    shellErrorsMatching,
    shellLogOffset,
    shot,
    taskbarInputReady,
    taskbarMove,
    wait,
} from '../common.js';

async function taskbarWindowTitles(ext, check, variant = 'shots') {
    if (!['keyfile', 'memory'].includes(GLib.getenv('GSETTINGS_BACKEND')))
        throw new Error('taskbarWindowTitles requires isolated settings');
    const settings = ext.stateObj._settings;
    const mutter = new Gio.Settings({schema_id: 'org.gnome.mutter'});
    const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const motion = new Gio.Settings({schema_id: 'org.gnome.desktop.a11y.interface'});
    await motionPreferenceSettled(ext);
    const saved = [[settings, 'taskbar-always-show'], [settings, 'taskbar-position'],
        [settings, 'taskbar-centered'], [settings, 'taskbar-window-titles'], [global.settings, 'favorite-apps'],
        [mutter, 'dynamic-workspaces'], [mutter, 'workspaces-only-on-primary'], [desktop, 'enable-animations'],
        [motion, 'reduced-motion'], [settings, 'phone-enabled']]
        .map(([object, key]) => [object, key, object.get_user_value(key)]);
    const layout = Main.layoutManager;
    const manager = global.workspace_manager;
    const firstDesk = manager.get_active_workspace();
    const appId = 'org.gnome.AndromedaWindowTitles';
    const desktopId = `${appId}.desktop`;
    // Six titles have to fit with room both for the re-labeling hysteresis
    // and to add two long labels that force the row to combine again.
    const title = variant === 'motion' ? 'Quarterly' : 'Plan';
    const renamed = 'Quarterly overview with a long document title that ends in an ellipsis';
    const system = Shell.AppSystem.get_default();
    const children = new Map();
    let feature, addedDesk, pointer, keyboard, drawer, drawerSource, pressed = false;
    const bar = () => (feature ?? ext.stateObj._features.get('taskbar'))?._bars
        .find(item => item.monitorIndex === layout.primaryIndex);
    const slots = () => [...(bar()?._windowButtons.values() ?? [])].filter(item => item.app.get_id() === desktopId);
    const fit = () => {
        const current = bar();
        const desk = manager.get_active_workspace();
        const lengths = new Map();
        const fixtureWidths = [];
        for (const item of current?._windowButtons.values() ?? []) {
            if (!item._window.located_on_workspace(desk))
                continue;
            const id = item.app.get_id();
            const width = item._restLength;
            lengths.set(id, (lengths.get(id) ?? 0) + width);
            if (id === desktopId)
                fixtureWidths.push(width);
        }
        const sum = current ? current._orderedApps.reduce((total, app) =>
            total + (lengths.get(app.get_id()) ?? current._dropPitch), 0) : null;
        const titleMode = current?._showTitles ? current._titleMode ?? 'pending' : 'icons';
        return {budget: current?._titleBudget() ?? null, sum, mode: current ? titleMode : null,
            pitch: current?._dropPitch ?? null, fixtureWidths,
            counts: {apps: current?._orderedApps.length ?? 0, pins: current?._pinnedIds.size ?? 0,
                hiddenApps: current?._hiddenApps.length ?? 0, windows: current?._windowButtons.size ?? 0,
                fixtureWindows: slots().length, shown: slots().filter(item => item.mapped && !item._titleHiding).length,
                clients: global.display.list_all_windows().filter(window => [...children.values()].includes(window.get_pid())).length}};
    };
    const until = async (name, predicate, detail = null) => {
        const ready = await poll(predicate, 5000, 20);
        check(`taskbarWindowTitles: ${name}`, ready, ready ? undefined : {...fit(), ...detail?.()});
        if (!ready)
            throw new Error(`taskbarWindowTitles: ${name}`);
    };
    const byProcess = child => global.display.list_all_windows().filter(window =>
        window.get_pid() === children.get(child));
    const launch = async (count, desk, windowTitle = title) => {
        const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
        launcher.setenv('WAYLAND_DISPLAY', global.context.get_wayland_compositor()?.get_wayland_display() ??
            GLib.getenv('WAYLAND_DISPLAY'), true);
        launcher.setenv('GDK_BACKEND', 'wayland', true);
        launcher.unsetenv('DISPLAY');
        const child = launcher.spawnv(['gjs', '-m', `${ext.path}/tools/probe/taskbar-window.js`, appId,
            `--windows=${count}`, `--title=${windowTitle}`, `--renamed-title=${renamed}`]);
        children.set(child, Number(child.get_identifier()));
        await until(`${count} fixture windows open`, () => byProcess(child).length === count &&
            byProcess(child).every(window => window.get_compositor_private()?.mapped));
        const windows = byProcess(child);
        for (const window of windows) {
            window.move_to_monitor(layout.primaryIndex);
            if (!window.located_on_workspace(desk))
                window.change_workspace(desk);
        }
        return {child, windows};
    };
    const now = () => GLib.get_monotonic_time();
    const escape = () => {
        keyboard.notify_keyval(now(), Clutter.KEY_Escape, Clutter.KeyState.PRESSED);
        keyboard.notify_keyval(now(), Clutter.KEY_Escape, Clutter.KeyState.RELEASED);
    };
    const release = () => {
        pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
        pressed = false;
    };
    const center = actor => {
        const {x, y, width, height} = allocatedBounds(actor);
        return [x + width / 2, y + height / 2];
    };
    const errorOffset = shellLogOffset();
    try {
        Main.overview.hide();
        ext.stateObj._features.get('app-drawer')?.close(false);
        desktop.set_boolean('enable-animations', true);
        motion.set_string('reduced-motion', 'no-preference');
        await until('animations on', () => St.Settings.get().enable_animations &&
            St.Settings.get().reducedMotion !== St.ReducedMotion.REDUCE);
        mutter.set_boolean('dynamic-workspaces', false);
        mutter.set_boolean('workspaces-only-on-primary', false);
        const secondDesk = Array.from({length: manager.n_workspaces}, (_, i) => manager.get_workspace_by_index(i))
            .find(desk => desk !== firstDesk) ?? (addedDesk = manager.append_new_workspace(false, global.get_current_time()));
        await until('fixture desktop entry installed', () => system.lookup_app(desktopId));
        global.settings.set_strv('favorite-apps', [desktopId]);
        settings.set_string('taskbar-position', 'bottom');
        settings.set_boolean('taskbar-always-show', true);
        settings.set_boolean('taskbar-centered', false);
        settings.set_boolean('taskbar-window-titles', false);
        feature = await featureReady(ext, 'taskbar');
        await taskbarInputReady(check, 'taskbarWindowTitles');
        await until('fixture app is pinned', () => bar()?._pinnedIds.has(desktopId));
        const appButton = () => bar()?.buttons.get(desktopId);
        const button = window => bar()._windowButtons.get(window.get_stable_sequence());
        const ready = (desk, expectedMode, total, shown) => {
            const current = bar();
            return current?._showTitles && current._titlesDesk === desk && current._titleMode === expectedMode &&
                !feature._pending && !feature._iconGeometryLater && !current._titleLayoutDirty &&
                !appButton()?._titleSlotAnimating &&
                slots().every(item => !item._titleSlotAnimating) &&
                slots().length === total && slots().filter(item => item.mapped && item.has_allocation()).length === shown &&
                appButton()?._slot.visible === (shown === 0);
        };
        const switchSettled = () => !Main.wm._workspaceAnimation._switchData && !Main.wm._switchInProgress;
        const activateDesk = desk => desk.activate(global.get_current_time());

        if (variant === 'motion') {
            settings.set_boolean('taskbar-window-titles', true);
            await launch(5, firstDesk);
            await launch(5, secondDesk);
            await until('five-window motion fixture is labeled', () =>
                switchSettled() && ready(firstDesk, 'labeled', 10, 5));
            const retained = new Map(slots().map(item => [item._window, item]));
            const frames = [];
            const id = global.stage.connect('after-paint', () => {
                if (!switchSettled())
                    frames.push(now() / 1000);
            });
            try {
                activateDesk(secondDesk);
                await until('five-to-five desk switch retains all slots', () => switchSettled() &&
                    ready(secondDesk, 'labeled', 10, 5) && [...retained].every(([window, item]) => button(window) === item));
            } finally {
                global.stage.disconnect(id);
            }
            const intervals = frames.slice(1).map((time, i) => time - frames[i]);
            check('taskbarWindowTitles: five-to-five desk slide maintains frame pacing', frames.length > 2 &&
                intervals.every(gap => gap <= 2.5 * outputPeriodMs()), {frames: frames.length, intervals});
            return;
        }

        const first = await launch(2, firstDesk);
        const third = await launch(1, firstDesk);
        const indicatorReady = item => !item._bounceTimeline && !item._indicator.get_transition('scale-x') &&
            [item._plate, item._indicator].every(actor => actor.mapped && actor.has_allocation());
        const indicatorGeometry = item => {
            const indicator = allocatedBounds(item._indicator);
            return {gap: indicator.y - allocatedBounds(item._plate).bottom,
                bottomInset: allocatedBounds(bar()).bottom - indicator.bottom};
        };
        await until('bottom with the key off shows one app button', () =>
            !bar()?._showTitles && !bar()?._windowButtons.size && appButton()?.mapped && indicatorReady(appButton()));
        const iconOnly = indicatorGeometry(appButton());
        settings.set_boolean('taskbar-window-titles', true);
        await until('three window labels are shown', () => ready(firstDesk, 'labeled', 3, 3) &&
            slots().every(item => item._titleLabel.text === title && indicatorReady(item)));
        const labeled = slots().map(indicatorGeometry);
        check('taskbarWindowTitles: labeled indicators match the icon-only plate gap and bar inset',
            iconOnly.gap > 0 && labeled.every(({gap, bottomInset}) => gap > 0 &&
                Math.abs(gap - iconOnly.gap) <= 1 && Math.abs(bottomInset - iconOnly.bottomInset) <= 1),
            {iconOnly, labeled});
        if (variant === 'shots')
            await shot('taskbar-rev4-desktop', global.stage, 0);

        const [a, b] = first.windows.map(button);
        const indicatorScale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const focusState = item => {
            const node = item._titleLabel.get_theme_node();
            return {width: allocatedBounds(item._indicator).width, color: node.get_foreground_color().to_string(),
                weight: node.get_font().get_weight()};
        };
        const focus = async (active, inactive, name) => {
            Main.activateWindow(active._window);
            await until(`focus ${name} and its indicators settle`, () => !feature._pending &&
                active.has_style_class_name('window-focused') && !inactive.has_style_class_name('window-focused') &&
                [active, inactive].every(indicatorReady));
            await paintFrame();
            const state = [active, inactive].map(focusState);
            check(`taskbarWindowTitles: focus ${name} paints 24/12 dp indicators and distinct label styles`,
                state[0].width === 24 * indicatorScale && state[1].width === 12 * indicatorScale &&
                state[0].color !== state[1].color && state[0].weight === 600 && state[1].weight === 500, {state, indicatorScale});
            return state;
        };
        const focusA = await focus(a, b, 'A');
        const current = bar();
        await until('row motion settles before measuring focus', () => ready(firstDesk, 'labeled', 3, 3) &&
            !current._overflowLater && current.row.has_allocation() && current.row.get_children().every(slot => {
                if (!slot.mapped)
                    return true;
                const child = slot.child;
                return slot.has_allocation() && !slot.get_transition('width') && !slot.get_transition('translation-x') &&
                    (!child || child.has_allocation() && !child.get_transition('translation-x') &&
                        !child.get_transition('scale-x'));
            }));
        await paintFrame();
        const buttons = [current.launcher, current.phone, current._overflow, ...current._allButtons()]
            .filter(item => item.mapped && item.has_allocation());
        const positions = () => buttons.map(item => allocatedBounds(item).x);
        const before = positions();
        const frames = [];
        const paintId = global.stage.connect('after-paint', () => frames.push(positions()));
        let focusB;
        try {
            focusB = await focus(b, a, 'B');
        } finally {
            global.stage.disconnect(paintId);
        }
        const maxDelta = Math.max(0, ...frames.flatMap(xs => xs.map((x, index) => Math.abs(x - before[index]))));
        check('taskbarWindowTitles: all button x positions stay fixed while focus moves',
            frames.length > 0 && maxDelta <= 0.5 &&
            focusA.every(({color}, index) => color === focusB[index].color),
            `max delta ${maxDelta.toFixed(3)} px (tolerance 0.5 px)`, true);
        const savedScheme = desktop.get_user_value('color-scheme');
        const dynamic = ext.stateObj._features.get('dynamic-color');
        const {isLightShell, wantsLightClass} = await import(`file://${ext.path}/lib/shellStyle.js`);
        try {
            for (const [scheme, light] of [['prefer-light', true], ['prefer-dark', false]]) {
                desktop.set_string('color-scheme', scheme);
                await until(`${scheme} taskbar theme applied`, () => isLightShell() === light &&
                    bar().has_style_class_name('andromeda-taskbar-light') === wantsLightClass());
                await dynamic?.whenIdle();
                await motionPreferenceSettled(ext);
                await paintFrame();
                await shot(`taskbar-rev6-focus-${light ? 'light' : 'dark'}`, global.stage, 0);
            }
        } finally {
            savedScheme ? desktop.set_value('color-scheme', savedScheme) : desktop.reset('color-scheme');
            await dynamic?.whenIdle();
            await motionPreferenceSettled(ext);
        }

        for (const edge of ['left', 'right']) {
            settings.set_string('taskbar-position', edge);
            await until(`${edge} bar keeps the title key and only shows the app button`, () =>
                bar()?._edgeName === edge && !bar()._showTitles && !bar()._windowButtons.size &&
                settings.get_boolean('taskbar-window-titles') && appButton()?.mapped && bar()._menuAnchor.has_allocation());
            const side = bar();
            side.popupMenu(layout.primaryMonitor.y + 24 * St.ThemeContext.get_for_stage(global.stage).scale_factor);
            await until(`${edge} menu opens without a title switch`, () => side._menu?.actor.mapped && !side._windowTitlesItem &&
                !side._menu._getMenuItems().some(item => item.label?.text === 'Show window titles'));
            side._menu.close({animate: false});
            settings.set_boolean('taskbar-window-titles', false);
            await paintFrame();
            check(`taskbarWindowTitles: ${edge} key off leaves the side bar in place`, side === bar());
            settings.set_boolean('taskbar-window-titles', true);
            await paintFrame();
            check(`taskbarWindowTitles: ${edge} key on leaves the side bar in place`, side === bar());
            if (variant === 'shots')
                await shot(`taskbar-rev4-side-${edge}`, global.stage, 0);
        }
        settings.set_string('taskbar-position', 'bottom');
        settings.set_boolean('taskbar-centered', true);
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const rowBounds = () => allocatedBounds(bar().row);
        const workArea = () => layout.getWorkAreaForMonitor(layout.primaryIndex);
        await until('centered titles center the whole row', () => bar()?._centered && ready(firstDesk, 'labeled', 3, 3) &&
            bar().row.has_allocation() && Math.abs(rowBounds().x + rowBounds().width / 2 -
                workArea().x - workArea().width / 2) <= 1);
        if (variant === 'shots')
            await shot('taskbar-rev4-centered-titles', global.stage, 0);

        settings.set_boolean('taskbar-centered', false);
        await until('start-aligned title row restored', () => !bar()?._centered && ready(firstDesk, 'labeled', 3, 3));
        const rtlBar = bar();
        const direction = rtlBar.get_text_direction();
        const restyleTitles = () => slots().forEach(item => item.style_changed());
        try {
            rtlBar.set_text_direction(Clutter.TextDirection.RTL);
            restyleTitles();
            await until('RTL puts the launcher and title plates at the right', () => {
                if (!rtlBar.launcher.has_allocation() || !button(first.windows[0])._iconPlate.has_allocation())
                    return false;
                const launcher = allocatedBounds(rtlBar.launcher);
                const firstButton = button(first.windows[0]);
                const plate = allocatedBounds(firstButton._iconPlate);
                const label = allocatedBounds(firstButton._titleLabel);
                return Math.abs(launcher.right - (layout.primaryMonitor.x + layout.primaryMonitor.width - 8 * scale)) <= 1 &&
                    label.right < plate.x && plate.right < launcher.x;
            });
        } finally {
            rtlBar.set_text_direction(direction);
            restyleTitles();
        }

        const more = await launch(3, firstDesk);
        await until('six window labels settle before adding pins', () => ready(firstDesk, 'labeled', 6, 6));
        settings.set_boolean('phone-enabled', true);
        await until('phone slot is visible and fit has settled', () => bar()?.phoneSlot.mapped &&
            bar().phoneSlot.has_allocation() && ready(firstDesk, 'labeled', 6, 6));
        const unpadded = fit();
        const pads = count => Array.from({length: count}, (_, i) => `${appId}Pad${i}.desktop`);
        const nearFullPins = pads(Math.floor((unpadded.budget - unpadded.sum) / unpadded.pitch));
        const dragId = `${appId}Pad${nearFullPins.length}.desktop`;
        await until('near-full drag fixture apps installed', () => [...nearFullPins, dragId].every(id => system.lookup_app(id)));
        global.settings.set_strv('favorite-apps', [desktopId, ...nearFullPins]);
        await until('labeled drag fixture has less than one pitch of room', () => {
            const {budget, sum, pitch} = fit();
            return ready(firstDesk, 'labeled', 6, 6) && nearFullPins.every(id => bar()._pinnedIds.has(id)) &&
                budget >= sum && budget - sum < pitch;
        });
        const {budget, sum, pitch} = fit();
        const seat = global.stage.context.get_backend().get_default_seat();
        pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
        keyboard = bouncerKeyboardDevice();
        drawer = await featureReady(ext, 'app-drawer');
        const windowButton = button(first.windows[0]);
        const openDrawerGap = async () => {
            drawer.open(bar().launcher);
            await until('external drawer app is ready to drag', () => drawer.isOpen && !drawer.isAnimating &&
                drawer._appButtons.get(dragId)?._iconPlate.has_allocation());
            drawerSource = drawer._appButtons.get(dragId);
            drawerSource.grab_key_focus();
            await paintFrame();
            const [x, y] = center(drawerSource._iconPlate);
            const [endX, endY] = center(windowButton._iconPlate);
            await taskbarMove(pointer, x, y);
            pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
            pressed = true;
            await wait(240);
            for (let i = 1; i <= 12; i++) {
                pointer.notify_absolute_motion(now(), Math.round(x + (endX - x) * i / 12),
                    Math.round(y + (endY - y) * i / 12));
                await wait(40);
            }
            await until('external drag opens a full gap and ellipsizes the squeezed label', () => {
                const current = bar();
                const gap = current._dropSlot;
                if (current._dropSource !== drawerSource || !gap?.has_allocation() || current._dropTimeline ||
                    !current._dropSqueeze?.has(windowButton._slot) || current._titleMode !== 'labeled' ||
                    !current.row.has_allocation() || !current.phoneSlot.has_allocation())
                    return false;
                const ellipsized = [...current._dropSqueeze].some(([slot, length]) => {
                    const label = slot.child._titleLabel.clutter_text;
                    return length < slot.child._restLength && label.has_allocation() && label.get_layout().is_ellipsized();
                });
                // Phone Link precedes the app slots, so check its trailing edge against the first app slot.
                const appSlots = current.row.get_children().filter(slot => slot.visible && (slot === gap || slot.child?.app));
                return gap.allocation.get_width() === 64 * scale && appSlots.every(slot => slot.has_allocation()) &&
                    appSlots.reduce((sum, slot) => sum + slot.allocation.get_width(), 0) === current._titleBudget() &&
                    allocatedBounds(appSlots[0]).x >= allocatedBounds(current.phoneSlot).right &&
                    rowBounds().right <= workArea().x + workArea().width && ellipsized;
            });
            await taskbarMove(pointer, ...center(bar()._dropSlot));
        };
        // Pins tune the budget in whole pitches. Use a temporary right strut
        // to leave at most 4 dp free, so the gap visibly squeezes the labels.
        const spare = Math.max(0, budget - sum - 4 * scale);
        let dragStrut;
        try {
            if (spare) {
                const {x, y, width, height} = workArea();
                const right = layout.primaryMonitor.x + layout.primaryMonitor.width;
                const left = x + width - spare;
                dragStrut = new Clutter.Actor({x: left, y: y + Math.floor(height / 2), width: right - left,
                    height: 1, opacity: 0});
                Shell.util_set_hidden_from_pick(dragStrut, true);
                layout.addChrome(dragStrut, {affectsStruts: true});
            }
            await until('drag fixture needs at least 40 dp of squeeze for a full gap', () => {
                const available = fit().budget;
                return available === budget - spare && ready(firstDesk, 'labeled', 6, 6) &&
                    available >= sum && sum + pitch - available >= 40 * scale;
            });
            await openDrawerGap();
            escape();
            release();
            await until('Escape restores natural window widths and keeps the row labeled', () =>
                !drawerSource._dragging && !drawerSource._draggable._grab && !bar()._dropSource && !bar()._dropSqueeze &&
                ready(firstDesk, 'labeled', 6, 6) && slots().every(item =>
                    item._slot.has_allocation() && item._slot.allocation.get_width() === item._restLength));
            await openDrawerGap();
            release();
            await until('dropping the drawer app pins it and combines the row', () =>
                !drawerSource._dragging && !drawerSource._draggable._grab && !bar()._dropSource && !bar()._heldSqueeze &&
                bar()._pinnedIds.has(dragId) && ready(firstDesk, 'combined', 6, 0));
        } finally {
            dragStrut?.destroy();
        }

        const headroom = unpadded.pitch + Math.max(...unpadded.fixtureWidths);
        const padCount = Math.max(0, Math.floor((unpadded.budget - unpadded.sum - headroom) / unpadded.pitch));
        const padding = pads(padCount);
        global.settings.set_strv('favorite-apps', [desktopId, ...padding]);
        await until('six window labels fit with fixture pins', () => fit().budget === unpadded.budget &&
            ready(firstDesk, 'labeled', 6, 6) &&
            padding.every(id => bar()._pinnedIds.has(id)));
        const six = fit();
        check('taskbarWindowTitles: six labels leave a pitch plus one measured label of headroom',
            six.budget - six.sum >= six.pitch + Math.max(...six.fixtureWidths), six);
        const widthDuration = item => item?._slot.get_transition('width')?.duration;
        const checkWidthTransition = async (name, nextMode, duration, change) => {
            const current = bar();
            const syncOverflow = current._syncOverflow;
            const frames = [];
            let widths;
            current._syncOverflow = function (...args) {
                const previousMode = this._titleMode;
                const result = syncOverflow.apply(this, args);
                if (previousMode !== nextMode && this._titleMode === nextMode)
                    widths = [widthDuration(windowButton), widthDuration(appButton())];
                return result;
            };
            const paintId = global.stage.connect('after-paint', () => {
                const {_slot: slot, _indicator: indicator} = windowButton;
                if (!widths || current._titleMode !== nextMode || !widthDuration(windowButton) ||
                    !paintsActor(indicator) || !indicator.has_allocation() || !slot.has_allocation())
                    return;
                const bounds = allocatedBounds(indicator);
                const slotBounds = allocatedBounds(slot);
                // Narrow slots can intentionally hide the indicator horizontally.
                if (Math.min(bounds.right, slotBounds.right) <= Math.max(bounds.x, slotBounds.x))
                    return;
                frames.push({clip: slot.has_clip ? slot.get_clip() : null, clipToAllocation: slot.clip_to_allocation,
                    width: Math.round(slot.allocation.get_width()), top: bounds.y - slotBounds.y,
                    bottom: bounds.bottom - slotBounds.y});
            });
            try {
                const result = await change();
                await until(name, () => widths?.every(width => width === adjustAnimationTime(duration)), () => ({widths}));
                await until(`${nextMode} width transition settles`, () => !widthDuration(windowButton) && !widthDuration(appButton()));
                check(`taskbarWindowTitles: labeled indicator stays inside the ${nextMode} width clip`, frames.length > 0 &&
                    frames.every(({clip, clipToAllocation, width, top, bottom}) => !clipToAllocation &&
                        clip && clip[0] === 0 && clip[2] === width &&
                        top >= clip[1] - 0.01 && bottom <= clip[1] + clip[3] + 0.01), {frames});
                return result;
            } finally {
                global.stage.disconnect(paintId);
                delete current._syncOverflow;
            }
        };
        const extra = await checkWidthTransition('combining shrinks window slots and grows the app slot together',
            'combined', 200, () => launch(2, firstDesk, renamed));
        await until('eight windows fall back to one app button', () => ready(firstDesk, 'combined', 8, 0));
        const eight = fit();
        check('taskbarWindowTitles: eight measured labels exceed the budget', eight.sum > eight.budget, eight);
        if (variant === 'shots')
            await shot('taskbar-rev4-when-full', global.stage, 0);

        const fullCount = Math.floor(bar()._rowBudget() / bar()._dropPitch) + 1;
        const fullPins = Array.from({length: fullCount}, (_, i) => `${appId}Pad${i}.desktop`);
        await until('overflow fixture pins installed', () => fullPins.every(id => system.lookup_app(id)));
        global.settings.set_strv('favorite-apps', [desktopId, ...fullPins]);
        await until('combined row falls back to app overflow', () =>
            bar()._titleMode === 'combined' && bar()._overflow.mapped && bar()._hiddenApps.length > 0);
        global.settings.set_strv('favorite-apps', [desktopId, ...padding]);
        await until('removing excess pins clears overflow', () => !bar()._hiddenApps.length);
        await checkWidthTransition('uncombining grows window slots and shrinks the app slot together', 'labeled', 250, () => {
            extra.child.force_exit();
            more.child.force_exit();
        });
        await until('closing the extra windows restores three labels', () => ready(firstDesk, 'labeled', 3, 3));

        const renamedWindow = third.windows[0];
        third.child.send_signal(10); // SIGUSR1 renames the already open fixture.
        await until('title change updates the existing button', () => button(renamedWindow)?._titleLabel.text === renamed &&
            !feature._windowTitleLater && !bar()._titleLayoutDirty);
        const target = button(renamedWindow);
        Main.activateWindow(renamedWindow);
        await until('window button follows focus and has plate geometry', () => {
            const [hasIcon, icon] = renamedWindow.get_icon_geometry();
            const plate = allocatedBounds(target._iconPlate);
            return target.has_style_class_name('window-focused') && hasIcon && icon.width === 40 * scale &&
                icon.height === 40 * scale && Math.abs(icon.x - plate.x) <= 1 && Math.abs(icon.y - plate.y) <= 1;
        });
        target.emit('clicked', Clutter.BUTTON_PRIMARY);
        await until('click minimizes just the focused window and keeps its slot', () => renamedWindow.minimized &&
            target.mapped && first.windows.every(window => !window.minimized));
        target.emit('clicked', Clutter.BUTTON_PRIMARY);
        await until('click restores the minimized window', () => !renamedWindow.minimized);

        renamedWindow.change_workspace(secondDesk);
        const other = await launch(7, secondDesk, renamed);
        await until('two labels with eight other-desk slots kept hidden', () => ready(firstDesk, 'labeled', 10, 2));
        const retained = new Map(slots().map(item => [item._window, item]));
        const stableSlots = () => [...retained].every(([window, item]) => button(window) === item);
        const iconTargets = windows => windows.every(window => window.get_icon_geometry()[0]);
        check('taskbarWindowTitles: first desk icon geometry', iconTargets(first.windows));
        activateDesk(secondDesk);
        await until('desk switch fades outgoing labels without resizing them', () =>
            bar()._titlesDesk === secondDesk && button(first.windows[0])._titleHiding &&
            button(first.windows[0]).mapped && !!button(first.windows[0]).get_transition('opacity') &&
            !widthDuration(button(first.windows[0])) && !widthDuration(appButton()));
        await until('switch to eight-window desk combines with icon geometry', () => switchSettled() &&
            ready(secondDesk, 'combined', 10, 0) && stableSlots() && iconTargets([renamedWindow, ...other.windows]));
        activateDesk(firstDesk);
        await until('switch back restores the same two labels', () => switchSettled() &&
            ready(firstDesk, 'labeled', 10, 2) && stableSlots());

        const source = button(first.windows[0]);
        const [x, y] = center(source._iconPlate);
        await taskbarMove(pointer, x, y);
        pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
        pressed = true;
        await paintFrame();
        await taskbarMove(pointer, x + 16 * scale, y);
        await until('drag the window button as its app', () => source._dragging);
        await taskbarMove(pointer, x + 20 * scale, y);
        await until('drag creates an app-group drop slot', () => bar()._dropSource === source);
        const dragGrabActor = global.stage.get_grab_actor();
        activateDesk(secondDesk);
        await until('desk switched while dragging', () => manager.get_active_workspace() === secondDesk);
        check('taskbarWindowTitles: drag holds the original desk layout', bar()._titlesDesk === firstDesk);
        const dragState = () => ({dragging: source._dragging, grab: !!source._draggable._grab,
            stageGrab: String(global.stage.get_grab_actor()),
            snapBack: source._draggable._animationInProgress, dropSource: !!bar()._dropSource,
            desk: bar()._titlesDesk?.index(), active: manager.get_active_workspace().index(), mode: bar()._titleMode,
            dirty: bar()._titleLayoutDirty, slots: slots().length, retained: stableSlots()});
        // WorkspaceAnimation takes a stage modal above DND's grab for the slide.
        await until('workspace slide returns input to DND', () => switchSettled() &&
            global.stage.get_grab_actor() === dragGrabActor && source._dragging, dragState);
        let cancelled = false;
        const cancelId = source._draggable.connect('drag-cancelled', () => { cancelled = true; });
        try {
            escape();
            await until('DND receives Escape on the new desk', () => cancelled, dragState);
        } finally {
            source._draggable.disconnect(cancelId);
            release();
        }
        await until('drag-end resync uses the new desk', () => switchSettled() &&
            !feature._dragging && !source._draggable._grab &&
            !bar()._dropSource && ready(secondDesk, 'combined', 10, 0) && stableSlots(), dragState);

    } finally {
        try {
            if (pressed) {
                escape();
                release();
            }
            drawerSource?.cancelDrag();
            drawer?.close(false);
            feature?._cancelDrags();
            pointer?.run_dispose();
        } finally {
            for (const [object, key, value] of saved)
                value ? object.set_value(key, value) : object.reset(key);
        }
        for (const child of children.keys())
            child.force_exit();
        if (manager.get_active_workspace() !== firstDesk)
            firstDesk.activate(global.get_current_time());
        await until('restored settings and fixture windows settle', () =>
            !feature?._rebuildLater && !feature?._pending && [...children.keys()].every(child => !byProcess(child).length));
        if (addedDesk && addedDesk.index() >= 0)
            manager.remove_workspace(addedDesk, global.get_current_time());
        await paintFrame();
        const errors = shellErrorsMatching(errorOffset, /JS ERROR|CRITICAL|Can't update stage views/);
        check('taskbarWindowTitles: no runtime errors', !errors.length, errors);
    }
}

export {taskbarWindowTitles};
