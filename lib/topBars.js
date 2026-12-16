import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {isDisposed} from './a11y.js';

const secondaryBars = new Map();

export function secondaryMonitors(layout = Main.layoutManager) {
    return layout.monitors.filter(monitor => monitor.index !== layout.primaryIndex);
}

export function setSecondaryBar(monitor, bar) {
    secondaryBars.set(monitor, bar);
}

export function clearSecondaryBars() {
    secondaryBars.clear();
}

export function topBarActor(monitorIndex) {
    const layout = Main.layoutManager;
    const monitor = layout.monitors[monitorIndex];
    if (!monitor)
        return null;
    if (monitorIndex === layout.primaryIndex)
        return layout.panelBox;
    const bar = secondaryBars.get(monitor);
    if (!bar)
        return null;
    if (isDisposed(bar) || !bar.get_stage()) {
        secondaryBars.delete(monitor);
        return null;
    }
    return bar;
}

export function topBarSurface(monitorIndex) {
    const bar = topBarActor(monitorIndex);
    return bar === Main.layoutManager.panelBox ? Main.panel : bar?.surface ?? null;
}

export function topBarRect(monitorIndex) {
    const bar = topBarActor(monitorIndex);
    if (!bar)
        return null;
    if (bar === Main.layoutManager.panelBox) {
        const {x, y, width, height} = bar;
        return {x, y, width, height};
    }
    // The chrome stays at rest while its surface slides on fullscreen exit.
    const monitor = Main.layoutManager.monitors[monitorIndex];
    return {x: Math.round(monitor.x), y: Math.round(monitor.y),
        width: Math.round(monitor.width), height: Math.round(bar.get_transformed_size()[1])};
}
