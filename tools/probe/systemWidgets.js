import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

export async function systemWidgets(ext, check, {paintFrame, poll, shot, wait, mode}) {
    if (Main.sessionMode.currentMode !== 'user')
        return;
    const {widgetDefinition} = await import(`file://${ext.path}/lib/desktopWidgets.js`);
    const s = St.ThemeContext.get_for_stage(global.stage).scale_factor;
    const area = Main.layoutManager.getWorkAreaForMonitor(Main.layoutManager.primaryIndex);
    const inset = 24 * s;
    const width = Math.min(960 * s, area.width - 2 * inset);
    const height = Math.min(420 * s, area.height - 2 * inset);
    const gap = 24 * s;
    const flyWidth = 88 * s;
    // Leave room for two wide cards and the fly in the expanded top row.
    const wideWidth = Math.min(376 * s, Math.floor((width - flyWidth - 2 * gap) / 2));
    const compactWidth = Math.min(184 * s, wideWidth);
    const rowHeight = Math.min(184 * s, Math.floor((height - gap) / 2));
    const shortHeight = Math.min(88 * s, rowHeight);
    const compactPitch = compactWidth + 16 * s, widePitch = wideWidth + gap;
    const secondRow = rowHeight + gap;
    const board = new St.Widget({x: area.x + inset, y: area.y + inset,
        width, height, layout_manager: new Clutter.FixedLayout()});
    board.add_accessible_state(Atk.StateType.HORIZONTAL);
    const minimized = global.workspace_manager.get_active_workspace().list_windows().filter(window =>
        !window.minimized && ![Meta.WindowType.DESKTOP, Meta.WindowType.DOCK].includes(window.get_window_type()));
    let flyActor = null;
    let pointer = null, savedPointer = null;
    try {
        for (const window of minimized) window.minimize();
        Main.layoutManager.uiGroup.insert_child_below(board, global.window_group);
        const create = (kind, x, y, w, h, preview = false) => {
            const item = {w, h};
            const widget = widgetDefinition(kind).create({noteItem: item, preview});
            widget.set_position(x, y);
            widget.set_size(w === 4 ? wideWidth : w === 2 ? compactWidth : flyWidth,
                h === 2 ? rowHeight : shortHeight);
            board.add_child(widget);
            return widget;
        };
        const disk = create('disk-space', 0, 0, 2, 2);
        const system = create('system-monitor', compactPitch, 0, 2, 2);
        const fly = create('fly', 2 * compactPitch, 0, 1, 1);
        const network = create('network-monitor', 0, secondRow, 2, 2);
        const networkPreview = create('network-monitor', compactPitch, secondRow, 4, 2, true);
        check('system widgets: live actors sample asynchronously', await poll(() =>
            disk._rows.length > 0 && system._metrics[2].value !== null &&
            fly._flies.length === 1 && !!fly._flies[0]._fly, 6000, 30));
        check('network widget: visible gate opens even without an active connection',
            await poll(() => network._source.active, 6000, 30));
        check('network widget: preview has sample rates and no live source', !networkPreview._source &&
            networkPreview.accessible_name === 'Network, Home Wi-Fi, download 2.4 megabytes per second, upload 120 kilobytes per second');
        const [flyInstance] = fly._flies;
        flyActor = flyInstance._fly;
        check('system widgets: fly is between windows and chrome',
            Main.layoutManager.uiGroup.get_children().indexOf(flyActor) ===
            Main.layoutManager.uiGroup.get_children().indexOf(global.window_group) + 1);
        check('system widgets: new fly has no frame ticker', flyInstance._state.parked && !fly._runtime._timeline);
        if (mode === 'shots') await shot('system-widgets-compact', board, 0);
        disk._spans.w = system._spans.w = 4;
        disk.set_size(wideWidth, rowHeight);
        system.set_position(widePitch, 0);
        system.set_size(wideWidth, rowHeight);
        fly.set_position(2 * widePitch, 0);
        network._spans.h = 1;
        network.set_size(compactWidth, shortHeight);
        await paintFrame();
        check('system widgets: every child DrawingArea is allocated', [disk._drawing, ...system._rows].every(actor =>
            actor.has_allocation() && actor.width > 0 && actor.height > 0));
        check('network widget: compact and sparkline cards allocate their icon and drawing',
            [network, networkPreview].every(widget => [widget._drawing, widget._icon].every(actor =>
                actor.has_allocation() && actor.width > 0 && actor.height > 0)));
        if (mode === 'shots') await shot('system-widgets-rows', board, 0);
        if (St.Settings.get().enable_animations) {
            // The recall should take the direct route to the sugar cube. A
            // pointer over the card makes it hover for up to six seconds.
            savedPointer = global.get_pointer().slice(0, 2);
            pointer = global.stage.context.get_backend().get_default_seat()
                .create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
            const parkX = area.x + 12 * s, parkY = area.y + 12 * s;
            // Mutter can put the first absolute motion from a new device at y=0.
            pointer.notify_absolute_motion(GLib.get_monotonic_time(), parkX, parkY);
            await wait(40);
            pointer.notify_absolute_motion(GLib.get_monotonic_time(), parkX, parkY);
            const pointerReady = await poll(() => {
                const [x, y] = global.get_pointer();
                return Math.abs(x - parkX) <= 1 && Math.abs(y - parkY) <= 1;
            }, 3000, 30);
            await paintFrame();
            const state = flyInstance._state;
            flyInstance._begin('flying', {duration: 1, target: {x: state.x - 120 * s, y: state.y}});
            check('system widgets: flight starts the shared clock', !!fly._runtime._timeline);
            const leftHome = await poll(() => {
                const home = fly._home();
                return home && Math.hypot(state.x - home.x, state.y - home.y) >= 24 * s;
            });
            fly.callFlyHome();
            const recalled = !!flyInstance._recall;
            const landed = await poll(() => {
                const home = fly._home();
                const [x, y] = global.get_pointer();
                return home && state.mode === 'resting' && !state.parked && !flyInstance._recall &&
                    !fly._runtime._timeline && !!flyInstance._timer &&
                    Math.hypot(state.x - home.x, state.y - home.y) < 1 && Math.hypot(state.x - x, state.y - y) >= 80 * s;
            }, 10000, 30);
            check('system widgets: recall lands and stops its clock', pointerReady && leftHome && recalled && landed,
                {pointerReady, leftHome, recalled, landed, pointer: global.get_pointer().slice(0, 2),
                    target: [parkX, parkY], mode: state.mode, parked: state.parked, clock: !!fly._runtime._timeline});
        }
        board.hide();
        await paintFrame();
        check('system widgets: hidden cards stop their sources', !disk._source.active && !system._source.active &&
            !network._source.active &&
            fly._flies.every(instance => !instance._timer) && !fly._geometryLater && !fly._runtime._timeline);
    } finally {
        try {
            board.destroy();
            pointer?.notify_absolute_motion(GLib.get_monotonic_time(), ...savedPointer);
            await paintFrame();
            check('system widgets: removal releases the external fly', !Main.layoutManager.uiGroup.get_children().includes(flyActor));
        } finally {
            for (const window of minimized) window.unminimize();
        }
    }
}
