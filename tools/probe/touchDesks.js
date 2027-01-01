import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

// Spec 27 Rev 5: use the real picker, its stock pan and the workspace wall.
export async function touchDesksProbe(ext, check, {deskCountFixture, featureReady, paintFrame, poll, probeDesktop, probeScale,
    shellErrorsMatching, shellLogOffset, spawnTaskbarWindow, wait, windowMotionDone}) {
    if (GLib.getenv('GSETTINGS_BACKEND') !== 'keyfile')
        throw new Error('touchDesks requires the isolated keyfile backend');
    const {_settings: settings, _features: features} = ext.stateObj;
    const saved = settings.get_user_value('desks-enabled');
    const desks = deskCountFixture(3);
    const seat = global.stage.context.get_backend().get_default_seat();
    const pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const touch = seat.create_virtual_device(Clutter.InputDeviceType.TOUCHSCREEN_DEVICE);
    const now = () => GLib.get_monotonic_time();
    const manager = global.workspace_manager;
    const active = () => manager.get_active_workspace_index();
    const overview = Main.overview;
    const controls = overview._overview.controls;
    const display = controls._workspacesDisplay;
    const tracker = display._swipeTracker;
    const pan = tracker._panGesture;
    const scroll = display._scrollAdjustment;
    const view = () => display._workspacesViews[Main.layoutManager.primaryIndex];
    const card = () => view()._workspaces[active()];
    const center = actor => {
        const {origin, size} = actor.get_transformed_extents();
        return [Math.round(origin.x + size.width / 2), Math.round(origin.y + size.height / 2)];
    };
    const empty = () => {
        const container = card()._container;
        const {origin, size} = container.get_transformed_extents();
        for (const fy of [0.75, 0.5, 0.25, 0.9, 0.1]) {
            for (const fx of [0.85, 0.7, 0.95]) {
                const point = [Math.round(origin.x + fx * size.width), Math.round(origin.y + fy * size.height)];
                if (global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, ...point) === container)
                    return point;
            }
        }
        throw new Error('touchDesks: no empty space on the active card');
    };
    let child, restoreScale, mouse = false, fingers = 0;
    const down = (at, count = 1) => {
        for (let slot = 0; slot < count; slot++)
            touch.notify_touch_down(now(), slot, at[0], at[1] + 18 * slot);
        fingers = count;
    };
    const move = (at, dx, dy = 0, time = now()) => {
        const x = at[0] + Math.round(dx), y = at[1] + Math.round(dy);
        if (mouse)
            pointer.notify_absolute_motion(time, x, y);
        for (let slot = 0; slot < fingers; slot++)
            touch.notify_touch_motion(time, slot, x, y + 18 * slot);
    };
    const slide = async (at, from, to, steps = 10) => {
        for (let i = 1; i <= steps; i++) {
            move(at, from + (to - from) * i / steps);
            await wait(16);
            await paintFrame();
        }
    };
    const up = (time = now()) => {
        if (mouse)
            pointer.notify_button(time, Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
        mouse = false;
        while (fingers)
            touch.notify_touch_up(time, --fingers);
    };
    const settle = async (label, index) => {
        check(`touchDesks: ${label}`, await poll(() => overview.visibleTarget && !overview.animationInProgress &&
            controls._stateAdjustment.value === 1 && !controls._stateAdjustment.gestureInProgress &&
            !display._gestureActive && !scroll.get_transition('value') && scroll.value === index && active() === index &&
            view()?._workspaces.every(actor => !actor.visible || actor.has_allocation()) && view().translation_x === 0, 5000, 30),
        {active: active(), scroll: scroll.value, visible: overview.visibleTarget, animating: overview.animationInProgress,
            gesture: display._gestureActive, easing: !!scroll.get_transition('value'), pull: view()?.translation_x});
        await paintFrame();
    };
    const show = async () => {
        overview.show();
        await settle('picker open on the middle desk', 1);
        await wait(300);
    };
    const middle = async () => {
        manager.get_workspace_by_index(1).activate(global.get_current_time());
        await settle('back on the middle desk', 1);
    };
    const close = async label => {
        check(`touchDesks: ${label} closes the picker on the middle desk`,
            await poll(() => !overview.visible && !overview.animationInProgress, 5000, 30) && active() === 1);
        await show();
    };
    const disable = async () => {
        settings.set_boolean('desks-enabled', false);
        check('touchDesks: desks disabled', await poll(() => !features.has('desks'), 5000, 30));
    };
    const offset = shellLogOffset();
    try {
        await probeDesktop(ext, check, 'touchDesks');
        restoreScale = await probeScale(check);
        await disable();
        const stockPoints = pan.min_n_points, stockThreshold = pan.begin_threshold;
        settings.set_boolean('desks-enabled', true);
        await featureReady(ext, 'desks');
        await desks.apply();
        manager.get_workspace_by_index(1).activate(global.get_current_time());
        child = spawnTaskbarWindow(ext, 'org.gnome.AndromedaTouchDesks');
        const windowFor = () => global.display.list_all_windows().find(window => window.get_pid() === Number(child.get_identifier()));
        check('touchDesks: window mapped', await poll(() => windowFor() && windowMotionDone(windowFor()), 10000, 30));
        const window = windowFor();
        window.change_workspace_by_index(1, false);
        await show();
        const preview = () => card()._windows.find(actor => actor.metaWindow === window);
        check('touchDesks: middle window preview', await poll(() => preview()?.mapped && preview().has_allocation(), 4000, 30));
        const spacing = center(view()._workspaces[2])[0] - center(card())[0];
        check('touchDesks: horizontal cards closer than a screen', spacing > 0 && spacing < display.width, {spacing, width: display.width});

        for (const fraction of [0.6, 0.3]) {
            const at = empty();
            down(at);
            await paintFrame();
            move(at, -24);
            await paintFrame();
            check('touchDesks: one finger recognized', display._gestureActive && pan.get_n_points() === 1 &&
                Math.abs(tracker.distance - spacing) <= 1, tracker.distance);
            const start = center(card())[0];
            const travel = Math.round(fraction * spacing);
            await slide(at, -24, -travel, 20);
            await wait(300);
            await paintFrame();
            const moved = start - center(card())[0];
            check('touchDesks: held card follows the finger before activation', active() === 1 &&
                Math.abs(moved - (travel - 24)) <= 3, {moved, expected: travel - 24, active: active()});
            up();
            if (fraction > 0.5) {
                await settle('past halfway switches to the next desk', 2);
                await middle();
            } else {
                await settle('short slow swipe returns to the same whole desk', 1);
            }
        }

        const flick = empty();
        down(flick);
        await paintFrame();
        await wait(20);
        const time = now() - 16000;
        move(flick, -24, 0, time);
        move(flick, -Math.round(spacing * 0.2), 0, time + 8000);
        up(time + 16000);
        await settle('short flick switches desks', 2);
        await middle();

        const onWindow = center(preview());
        down(onWindow);
        await slide(onWindow, 0, -spacing * 0.6);
        check('touchDesks: a sideways window drag leaves the tracker idle', !display._gestureActive &&
            pan.min_n_points === stockPoints && active() === 1);
        // Back over its own desk, so the drop doesn't move the window to the next one.
        await slide(onWindow, -spacing * 0.6, 0);
        up();
        await settle('one finger on a window keeps the desk', 1);
        check('touchDesks: the window stays on its desk', await poll(() => preview()?.mapped && preview().has_allocation(), 4000, 30));

        down(empty());
        await paintFrame();
        up();
        await close('empty tap');
        const diagonal = empty();
        down(diagonal);
        await paintFrame();
        await wait(100);
        // Fixed event times: the flick must not depend on how fast this machine paints.
        // A frame per move, because the exit swipe samples its speed once per frame.
        const began = now() - 80000;
        for (let i = 1; i <= 10; i++) {
            move(diagonal, -4 * i, 12 * i, began + 8000 * i);
            await paintFrame();
        }
        check('touchDesks: a mostly downward swipe leaves the tracker idle', !display._gestureActive && active() === 1);
        up(began + 80000);
        await close('mostly downward swipe');

        // Everything with its own sideways touch keeps it, and none of it switches desks.
        const workspace = manager.get_active_workspace();
        const ignored = async (label, at, distance) => {
            down(at);
            await paintFrame();
            await slide(at, 0, distance);
            check(`touchDesks: one finger on ${label} leaves the tracker idle`, !display._gestureActive &&
                pan.min_n_points === stockPoints && manager.get_active_workspace() === workspace);
            up();
            await wait(300);
            check(`touchDesks: one finger on ${label} keeps the desk`, manager.get_active_workspace() === workspace && active() === 1, active());
        };
        const thumbnail = controls._thumbnailsBox._thumbnails[1];
        check('touchDesks: desk thumbnail shown', thumbnail?.mapped === true);
        await ignored('a desk thumbnail', center(thumbnail), -30);
        await settle('picker still open after the thumbnail drag', 1);
        const entry = controls.searchEntry;
        const entryShown = entry.mapped && entry.get_transformed_extents().size.width > 0;
        console.log(`touchDesks: overview search box shown=${entryShown}`);
        if (entryShown) {
            await ignored('the search box', center(entry), -spacing * 0.6);
            await settle('picker still open after the search box drag', 1);
        }
        overview.hide();
        await poll(() => !overview.visible && !overview.animationInProgress, 5000, 30);
        const drawer = features.get('app-drawer');
        drawer.open();
        check('touchDesks: app drawer open', await poll(() => drawer.isOpen && !drawer.isAnimating && drawer._panel.mapped, 8000, 30));
        await ignored('the app drawer', center(drawer._panel), -spacing * 0.6);
        if (drawer.isOpen)
            drawer.close();
        await poll(() => !drawer.isOpen && !drawer.isAnimating, 5000, 30);
        await show();

        const three = center(preview());
        down(three, 3);
        await paintFrame();
        await slide(three, 0, -display.width * 0.6);
        check('touchDesks: three fingers on a window use stock distance', display._gestureActive &&
            pan.get_n_points() === 3 && tracker.distance === display.width, {distance: tracker.distance, width: display.width});
        up();
        await settle('three fingers switch desks', 2);

        await middle();
        const two = empty();
        down(two, 2);
        await paintFrame();
        await slide(two, 0, -spacing * 0.6);
        check('touchDesks: two fingers on empty space leave the tracker idle', !display._gestureActive && active() === 1);
        up();
        await settle('two fingers keep the desk', 1);
        const threeEmpty = empty();
        down(threeEmpty, 3);
        await paintFrame();
        await slide(threeEmpty, 0, -display.width * 0.6);
        check('touchDesks: three fingers on empty space use stock distance', display._gestureActive &&
            tracker.distance === display.width, {distance: tracker.distance, width: display.width});
        up();
        await settle('three fingers on empty space switch desks', 2);

        const press = empty();
        pointer.notify_absolute_motion(now(), ...press);
        await paintFrame();
        pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
        mouse = true;
        await slide(press, 0, -spacing * 0.6);
        check('touchDesks: mouse leaves the tracker idle', !display._gestureActive && active() === 2);
        up();
        await settle('mouse drag keeps the desk', 2);

        const edge = empty();
        down(edge);
        await slide(edge, 0, -spacing * 0.3);
        check('touchDesks: the last desk stretches', view().translation_x < 0 && active() === 2, view().translation_x);
        up();
        await settle('last desk springs back', 2);
        await probeDesktop(ext, check, 'touchDesks');
        manager.get_workspace_by_index(1).activate(global.get_current_time());
        await poll(() => !Main.wm._workspaceAnimation._switchData && !scroll.get_transition('value') && scroll.value === 1, 5000, 30);
        await show();
        const held = empty();
        down(held);
        await paintFrame();
        await slide(held, 0, -spacing * 0.4);
        check('touchDesks: one finger held mid-swipe', display._gestureActive && pan.min_n_points === 1);
        await disable();
        move(held, -spacing * 0.8);
        await wait(100);
        up();
        check('touchDesks: disabling mid-swipe settles on the same desk', await poll(() => !display._gestureActive &&
            !scroll.get_transition('value') && scroll.value === 1 && active() === 1, 5000, 30), {scroll: scroll.value, active: active(), gesture: display._gestureActive, easing: !!scroll.get_transition('value')});
        check('touchDesks: stock pan restored', pan.min_n_points === stockPoints && pan.begin_threshold === stockThreshold,
            {points: pan.min_n_points, threshold: pan.begin_threshold, stockPoints, stockThreshold});
        const errors = shellErrorsMatching(offset, /JS ERROR|CRITICAL|Can't update stage views/);
        check('touchDesks: no Shell errors', errors.length === 0, errors);
    } finally {
        up();
        overview.hide();
        await poll(() => !overview.visible, 5000, 30);
        child?.force_exit();
        await desks.restore();
        if (saved)
            settings.set_value('desks-enabled', saved);
        else
            settings.reset('desks-enabled');
        await restoreScale?.();
        await featureReady(ext);
    }
}
