export const BAR_HEIGHT = 56;
export const TASKBAR_START_INSET = 8;

export function taskbarEdge(settings) {
    const edge = settings.get_string('taskbar-position');
    return edge === 'left' || edge === 'right' ? edge : 'bottom';
}

export function barRestingRect(monitor, edge, thickness, topInset = 0) {
    if (edge === 'left' || edge === 'right') {
        return {x: edge === 'left' ? monitor.x : monitor.x + monitor.width - thickness,
            y: monitor.y + topInset, width: thickness, height: monitor.height - topInset};
    }
    return {x: monitor.x, y: monitor.y + monitor.height - thickness,
        width: monitor.width, height: thickness};
}

// The caller uses thickness for the cross-axis bounds of each pick box. `gaps` are slots
// with nothing to press in them (a desk pill that is not showing): between two targets the
// midpoint rule already covers one, and at an end of the row the item beside it takes it.
export function edgeHitZones(targets, thickness, leadEdge = null, gaps = []) {
    const zones = targets.map(({start, end}) => ({start, end}));
    if (!zones.length)
        return zones;

    const order = targets.map((_target, index) => index).sort((a, b) => targets[a].start - targets[b].start);
    const first = order[0];
    const last = order[order.length - 1];
    zones[first].start = leadEdge !== null && leadEdge <= targets[first].start
        ? leadEdge : Math.min(targets[first].start, targets[first].slotStart);
    zones[last].end = leadEdge !== null && leadEdge >= targets[last].end
        ? leadEdge : Math.max(targets[last].end, targets[last].slotEnd);
    for (const gap of gaps) {
        if (gap.end <= targets[first].start)
            zones[first].start = Math.min(zones[first].start, gap.start);
        if (gap.start >= targets[last].end)
            zones[last].end = Math.max(zones[last].end, gap.end);
    }

    for (let i = 1; i < order.length; i++) {
        const a = order[i - 1], b = order[i];
        const end = targets[a].end, start = targets[b].start;
        if (end <= start)
            zones[a].end = zones[b].start = (end + start) / 2;
    }
    return zones;
}

// Stage coordinates. Each circle is centered at the diagonally opposite corner
// of its square, with the cutout tangent to the straight taskbar edge.
export function taskbarFilletRects(frame, bar, edge, radius, area, dividerSide = null) {
    const right = frame.x + frame.width;
    const bottom = frame.y + frame.height;
    if (edge === 'bottom') {
        if (Math.abs(bottom - bar.y) > 1)
            return [];
        const corners = [];
        if (dividerSide !== 'right' && Math.abs(frame.x - area.x) <= 1 &&
            frame.x >= bar.x && frame.x + radius <= bar.x + bar.width)
            corners.push({corner: 'bottom-left', x: Math.round(frame.x), y: Math.round(bar.y) - radius});
        if (dividerSide !== 'left' && Math.abs(right - (area.x + area.width)) <= 1 &&
            right - radius >= bar.x && right <= bar.x + bar.width)
            corners.push({corner: 'bottom-right', x: Math.round(right) - radius, y: Math.round(bar.y) - radius});
        return corners;
    }
    const left = edge === 'left';
    const inner = left ? bar.x + bar.width : bar.x;
    if (Math.abs((left ? frame.x : right) - inner) > 1 || dividerSide === (left ? 'right' : 'left'))
        return [];
    const corners = [];
    const x = Math.round(inner) - (left ? 0 : radius);
    if (Math.abs(frame.y - area.y) <= 1 && frame.y >= bar.y && frame.y + radius <= bar.y + bar.height)
        corners.push({corner: left ? 'top-left' : 'top-right', x, y: Math.round(frame.y)});
    if (Math.abs(bottom - (area.y + area.height)) <= 1 && bottom - radius >= bar.y && bottom <= bar.y + bar.height)
        corners.push({corner: left ? 'bottom-left' : 'bottom-right', x, y: Math.round(bottom) - radius});
    return corners;
}

export function subtractBar(area, bar, edge) {
    const result = {x: area.x, y: area.y, width: area.width, height: area.height};
    if (!bar)
        return result;
    if (edge === 'left') {
        result.x = Math.min(area.x + area.width, Math.max(area.x, bar.x + bar.width));
        result.width = area.x + area.width - result.x;
    } else if (edge === 'right') {
        result.width = Math.max(0, Math.min(area.x + area.width, bar.x) - area.x);
    } else {
        result.height = Math.max(0, Math.min(area.y + area.height, bar.y) - area.y);
    }
    return result;
}

export function bottomDrawerX(monitor, width, centered, rtl, scale) {
    if (centered)
        return monitor.x + (monitor.width - width) / 2;
    const inset = TASKBAR_START_INSET * scale;
    return monitor.x + (rtl ? monitor.width - width - inset : inset);
}

export function sideDrawerGeometry(monitor, area, bar, edge, width, scale, startY = null) {
    const height = Math.max(0, Math.floor(Math.min(800 * scale,
        monitor.height * 3 / 4, area.height - 16 * scale)));
    const x = edge === 'left' ? bar.x + bar.width + 8 * scale : bar.x - 8 * scale - width;
    const y = startY === null ? area.y + (area.height - height) / 2
        : Math.round(Math.max(area.y + 8 * scale, Math.min(startY, area.y + area.height - 8 * scale - height)));
    const shift = edge === 'left' ? bar.x + bar.width - x - width : bar.x - x;
    return {x, y, width, height, shift, clip: subtractBar(monitor, bar, edge)};
}
