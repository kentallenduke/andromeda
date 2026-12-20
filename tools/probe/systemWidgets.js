import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Meta from 'gi://Meta';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

export async function systemWidgets(ext, check, {paintFrame, poll, shot, mode}) {
    if (Main.sessionMode.currentMode !== 'user')
        return;
    const {widgetDefinition} = await import(`file://${ext.path}/lib/desktopWidgets.js`);
    const s = St.ThemeContext.get_for_stage(global.stage).scale_factor;
    const area = Main.layoutManager.getWorkAreaForMonitor(Main.layoutManager.primaryIndex);
    const inset = 24 * s;
    const width = Math.min(960 * s, area.width - 2 * inset);
    const height = Math.min(420 * s, area.height - 2 * inset);
    const gap = 24 * s;
    // Leave room for two wide cards in the expanded top row.
    const wideWidth = Math.min(376 * s, Math.floor((width - gap) / 2));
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
    try {
        for (const window of minimized) window.minimize();
        Main.layoutManager.uiGroup.insert_child_below(board, global.window_group);
        const create = (kind, x, y, w, h, preview = false) => {
            const item = {w, h};
            const widget = widgetDefinition(kind).create({noteItem: item, preview});
            widget.set_position(x, y);
            widget.set_size(w === 4 ? wideWidth : compactWidth, h === 2 ? rowHeight : shortHeight);
            board.add_child(widget);
            return widget;
        };
        const disk = create('disk-space', 0, 0, 2, 2);
        const system = create('system-monitor', compactPitch, 0, 2, 2);
        const network = create('network-monitor', 0, secondRow, 2, 2);
        const networkPreview = create('network-monitor', compactPitch, secondRow, 4, 2, true);
        check('system widgets: live actors sample asynchronously', await poll(() =>
            disk._rows.length > 0 && system._metrics[2].value !== null, 6000, 30));
        check('network widget: visible gate opens even without an active connection',
            await poll(() => network._source.active, 6000, 30));
        check('network widget: preview has sample rates and no live source', !networkPreview._source &&
            networkPreview.accessible_name === 'Network, Home Wi-Fi, download 2.4 megabytes per second, upload 120 kilobytes per second');
        if (mode === 'shots') await shot('system-widgets-compact', board, 0);
        disk._spans.w = system._spans.w = 4;
        disk.set_size(wideWidth, rowHeight);
        system.set_position(widePitch, 0);
        system.set_size(wideWidth, rowHeight);
        network._spans.h = 1;
        network.set_size(compactWidth, shortHeight);
        await paintFrame();
        check('system widgets: every child DrawingArea is allocated', [disk._drawing, ...system._rows].every(actor =>
            actor.has_allocation() && actor.width > 0 && actor.height > 0));
        check('network widget: compact and sparkline cards allocate their icon and drawing',
            [network, networkPreview].every(widget => [widget._drawing, widget._icon].every(actor =>
                actor.has_allocation() && actor.width > 0 && actor.height > 0)));
        if (mode === 'shots') await shot('system-widgets-rows', board, 0);
        board.hide();
        await paintFrame();
        check('system widgets: hidden cards stop their sources', !disk._source.active && !system._source.active &&
            !network._source.active);
    } finally {
        board.destroy();
        for (const window of minimized) window.unminimize();
    }
}
