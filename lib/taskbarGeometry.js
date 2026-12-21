import {barSizeFor, effectiveBarSetting} from './barSize.js';

function taskbarSizes({thickness, appButton, iconPlate, plateShift, pitch, launcherWidth, phoneWidth,
    dividerWidth, dividerHeight, titleLead, titleTrail, titleGap, titleFont, attentionHop, edgeMarkLength, edgeMarkThickness}) {
    const gap = pitch - appButton;
    const launcherMargin = gap / 2;
    const plateInset = (appButton - iconPlate) / 2;
    // The side launcher centers its pill with 3 of the 8 dp margin inside its slot.
    const sideInset = Math.round(launcherMargin * 3 / 8);
    const sideLauncherPill = Object.freeze({
        width: iconPlate - plateInset,
        height: launcherWidth - 2 * sideInset,
    });
    const launcherPill = Object.freeze({width: launcherWidth, height: iconPlate});
    const phonePill = Object.freeze({width: phoneWidth, height: iconPlate});
    // Keep glyphs and shadow layers in proportion to the original plate.
    const plateScale = iconPlate / 40;
    const pillGlyph = Math.round(24 * plateScale);
    const deskGlyph = Math.round(20 * plateScale);
    const outerInset = (thickness - appButton) / 2;
    const indicatorEdgeGap = 2;
    // The overflow cluster box and the side desk arrow sit between the plate and button sizes.
    const insetButton = (appButton + iconPlate) / 2;
    return Object.freeze({
        thickness, appButton, iconPlate, plateShift, pitch, launcherMargin, launcherPill, phonePill, sideLauncherPill,
        attentionHop, edgeMark: Object.freeze({length: edgeMarkLength, thickness: edgeMarkThickness}),
        // The bottom row starts with the launcher pill and half an app gap.
        rowStart: launcherPill.width + launcherMargin,
        sideLauncherHeight: sideLauncherPill.height + 2 * sideInset,
        sideLauncherMargin: launcherMargin - sideInset,
        // Both divider slots take up two app gaps, with the bar centered in the slot.
        dividerAWidth: 2 * gap,
        dividerBWidth: 2 * gap,
        dividerBar: Object.freeze({width: dividerWidth, height: dividerHeight}),
        // The reserve includes one full item gap even when the side slot is in use.
        phoneReserve: phonePill.width + gap,
        sidePhonePadding: Object.freeze({top: gap - sideInset, bottom: sideInset}),
        pillGlyph,
        deskPill: Object.freeze({
            // The desk track matches the launcher and leaves one full gap after the previous pill.
            bottom: Object.freeze({lead: gap, trail: 0, pill: launcherPill.width, arrow: appButton,
                thickness: launcherPill.height, padding: Math.round(12 * plateScale), glyph: deskGlyph,
                spacing: Math.round(4 * plateScale)}),
            side: Object.freeze({lead: gap - sideInset, trail: sideInset, pill: sideLauncherPill.height,
                arrow: insetButton, thickness: sideLauncherPill.width, padding: Math.round(8 * plateScale),
                glyph: deskGlyph, spacing: Math.round(2 * plateScale)}),
            rollDistance: Math.round(11 * plateScale),
        }),
        windowTitle: Object.freeze({height: appButton, paddingStart: titleLead, paddingEnd: titleTrail,
            gap: titleGap, fontSize: titleFont, maxWidthEm: 11.43}),
        overflow: Object.freeze({
            // Each cell has one plate inset on either side of the button along the bar.
            along: appButton + 2 * plateInset,
            across: appButton,
            iconBox: insetButton,
            gap: 8,
            padding: 8,
            edgeInset: 8,
        }),
        indicator: Object.freeze({
            length: 12, thickness: 2, minimizedLength: 6, edgeGap: indicatorEdgeGap,
            // The translation starts at the button's outer edge. Leave 2 dp to the bar edge.
            offset: outerInset - indicatorEdgeGap,
            bounceOffset: outerInset,
            bouncePeak: iconPlate / 2,
        }),
        // ShadowGenerator uses a key light offset of 1/48 of the plate diameter.
        iconShadow: Object.freeze([
            Object.freeze({x: 0, y: 0, blur: 1.8 * plateScale, alpha: 25 / 255}),
            Object.freeze({x: 0, y: iconPlate / 48, blur: 1.8 * plateScale, alpha: 7 / 255}),
        ]),
        notificationGlow: Object.freeze([
            Object.freeze({blur: 6 * plateScale, spread: plateScale, alpha: 0.55}),
            Object.freeze({blur: 2 * plateScale, alpha: 0.4}),
        ]),
        dropGhostStroke: Math.round(2 * plateScale),
        popupGap: 8,
        tooltip: Object.freeze({gap: 4, arrowSize: 10, sideArrowOverlap: 3}),
    });
}

export const NORMAL = taskbarSizes({
    thickness: 56, appButton: 48, iconPlate: 40, plateShift: 0, pitch: 64, launcherWidth: 68, phoneWidth: 48,
    dividerWidth: 3, dividerHeight: 21, titleLead: 4, titleTrail: 16, titleGap: 10, titleFont: 14,
    attentionHop: 16, edgeMarkLength: 28, edgeMarkThickness: 4,
});

export const COMPACT = taskbarSizes({
    thickness: 36, appButton: 32, iconPlate: 28, plateShift: 2, pitch: 36, launcherWidth: 48, phoneWidth: 32,
    dividerWidth: 2, dividerHeight: 16, titleLead: 2, titleTrail: 12, titleGap: 6, titleFont: 13,
    attentionHop: 12, edgeMarkLength: 24, edgeMarkThickness: 3,
});

export function taskbarTable(settings, monitor, sessionMode = 'user') {
    return barSizeFor(effectiveBarSetting(settings, sessionMode), monitor) === 'compact' ? COMPACT : NORMAL;
}

// Offsets in stage coordinates, toward the work area.
export function taskbarPlateOffset(sizes, edge, scale) {
    const shift = Math.round(sizes.plateShift * scale);
    if (shift === 0)
        return {x: 0, y: 0};
    if (edge === 'bottom')
        return {x: 0, y: -shift};
    return {x: edge === 'left' ? shift : -shift, y: 0};
}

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

// The same corner piece for the glass shader, in the fillet's own coordinates: it reaches `overlap` under the bar,
// and `notch` is the circle's center, measured from the rectangle's origin, and its radius.
export function filletNotch({corner, x, y}, edge, radius, overlap) {
    const left = edge === 'left' ? overlap : 0;
    return {key: corner, x: x - left, y, width: radius + (edge === 'bottom' ? 0 : overlap),
        height: radius + (edge === 'bottom' ? overlap : 0),
        notch: [left + (corner.endsWith('right') ? 0 : radius), corner.startsWith('bottom') ? 0 : radius, radius]};
}

// A piece that slides with its desk, cut where the bar ends so it never shows on the next monitor. Null once it has left.
export function slidingNotch(piece, barWidth, overlap, key) {
    const {x, y, width, height, notch: [centerX, centerY, radius]} = filletNotch(piece, 'bottom', piece.radius, overlap);
    const left = Math.max(x, 0);
    const right = Math.min(x + width, barWidth);
    return right > left
        ? {key, x: left, y, width: right - left, height, notch: [centerX + x - left, centerY, radius]} : null;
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

// Tiles leave nothing of the desktop uncovered when the left one reaches the right one in the top and the bottom row.
// They meet in the middle, or where a split moved their inner edges.
export function tilesFillArea(tiles) {
    return ['top', 'bottom'].every(row => {
        const [left, right] = ['left', 'right'].map(column =>
            tiles.filter(tile => tile?.side === column || tile?.side === `${row}-${column}`).map(tile => tile.split ?? 0.5));
        return left.length > 0 && right.length > 0 && Math.max(...left) >= Math.min(...right);
    });
}
