import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {easeActor, EMPHASIZED_DECELERATE, STANDARD_ACCELERATE} from './motion.js';
import {sameRect} from './rect.js';

export function sheetPlacement(width, scale, monitor = null) {
    const [px, py] = global.get_pointer();
    monitor ??= Main.layoutManager.findMonitorForPoint(px, py)?.index ?? Main.layoutManager.primaryIndex;
    const area = Main.layoutManager.getWorkAreaForMonitor(monitor);
    width = Math.min(width, Math.max(1, area.width - 32 * scale));
    const x = Math.max(area.x + 16 * scale, Math.min(px + 8 * scale, area.x + area.width - width - 16 * scale));
    return {x, y: py, area, pointerX: px, monitor, width};
}

// The work area signal also reports other monitors and desks.
export function sheetAreaChanged({area, monitor}) {
    return !sameRect(area, Main.layoutManager.getWorkAreaForMonitor(monitor));
}

export function positionSheet(surfaces, sheet, placement, width, scale, height) {
    const {area, x, y: pointerY, pointerX} = placement;
    const total = Math.ceil(height);
    const above = pointerY + 8 * scale + total > area.y + area.height - 16 * scale;
    placement.above = above;
    const top = above ? pointerY - 8 * scale - total : pointerY + 8 * scale;
    const y = Math.max(area.y + 16 * scale, Math.min(top, area.y + area.height - 16 * scale - total));
    surfaces.set_position(Math.round(x), Math.round(y));
    surfaces.height = total;
    sheet.height = total;
    surfaces.set_pivot_point(Math.max(0, Math.min(1, (pointerX - x) / width)), above ? 1 : 0);
}

export function showSheet(surfaces) {
    if (!St.Settings.get().enable_animations)
        return;
    surfaces.opacity = 0;
    surfaces.set_scale(0.95, 0.95);
    easeActor(surfaces, {opacity: 255, scale_x: 1, scale_y: 1, duration: 150}, EMPHASIZED_DECELERATE);
}

export function hideSheet(surfaces, animate, done) {
    surfaces.remove_all_transitions();
    if (animate && St.Settings.get().enable_animations)
        easeActor(surfaces, {opacity: 0, duration: 100, onComplete: done}, STANDARD_ACCELERATE);
    else
        done();
}
