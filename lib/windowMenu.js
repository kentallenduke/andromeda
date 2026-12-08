import {defaultDeskName, isDefaultDeskName} from './desksSettings.js';

// Descriptions keep Shell objects out of the menu's visibility and ordering rules.
export function windowMenuDesks(names, current, sticky = false) {
    return sticky ? [] : names.map((name, index) => ({index,
        name: isDefaultDeskName(name ?? '') ? defaultDeskName(index) : name}))
        .filter(desk => desk.index !== current);
}

// All lengths are in the same units (stage pixels in Shell, logical pixels in tests).
export function windowMenuFitY(y, height, workArea) {
    return Math.max(workArea.y, Math.min(y, workArea.y + workArea.height - height));
}

export function windowMenuDeskLayout(rowHeights, {menuY, baseHeight, workArea, trayInset = 14}) {
    const bottom = workArea.y + workArea.height;
    const available = bottom - Math.max(menuY, workArea.y) - baseHeight - trayInset;
    const maxHeight = workArea.height - baseHeight - trayInset;
    let visibleRows = 0, rowsHeight = 0;
    for (const rowHeight of rowHeights.slice(0, 5)) {
        const next = rowsHeight + rowHeight;
        if (Math.round(next) > maxHeight || (visibleRows >= 2 && Math.round(next) > available))
            break;
        rowsHeight = next;
        visibleRows++;
    }
    rowsHeight = Math.round(rowsHeight);
    const height = rowsHeight + (visibleRows ? trayInset : 0);
    const y = windowMenuFitY(menuY, baseHeight + height, workArea);
    return {visibleRows, rowsHeight, height, y};
}

export function windowMenuItems(window, app = {}) {
    const windowing = [];
    if (window.canMaximize)
        windowing.push('maximize', 'tile-left', 'tile-right');
    if (!window.maximized && !window.aboveForbidden)
        windowing.push('above');
    const actions = ['screenshot'];
    if (app.canOpenNewWindow)
        actions.push('new-window');
    if (app.taskbarEnabled && app.windowsOnDesk >= 2)
        actions.push('manage-windows');
    if (window.hasWorkspaces && !window.sticky && window.otherDesks > 0)
        actions.push('desks');
    if (window.monitorCount > 1)
        actions.push(...(window.monitorDirections ?? []).map(direction => `monitor-${direction}`));
    if (window.hasWorkspaces)
        actions.push('sticky');
    if (window.canMinimize)
        actions.push('minimize');
    const quarters = window.canTileQuarter
        ? ['tile-top-left', 'tile-top-right', 'tile-bottom-left', 'tile-bottom-right'] : [];
    return {windowing, quarters, actions, close: !!window.canClose};
}

export function windowMenuTileSide({tile, maximized, verticallyMaximized, frame, area}) {
    if (tile === 'left' || tile === 'right')
        return tile;
    if (maximized || !verticallyMaximized || frame.width >= area.width)
        return null;
    if (Math.abs(frame.x - area.x) <= 1)
        return 'left';
    if (Math.abs(frame.x + frame.width - area.x - area.width) <= 1)
        return 'right';
    return null;
}

// With the divider off, invoke Mutter's half-tile action through its configured shortcut.
export function windowMenuShortcut(accelerator, keys) {
    const modifiers = {shift: 'Shift_L', control: 'Control_L', ctrl: 'Control_L',
        primary: 'Control_L', alt: 'Alt_L', mod1: 'Alt_L', super: 'Super_L',
        mod4: 'Super_L', meta: 'Meta_L', hyper: 'Hyper_L'};
    const names = [...accelerator.matchAll(/<([^>]+)>/g)].map(match => modifiers[match[1].toLowerCase()]);
    names.push(accelerator.replace(/<[^>]+>/g, ''));
    const values = names.map(name => keys[`KEY_${name}`]);
    return values.every(value => value > 0) ? [...new Set(values)] : null;
}
