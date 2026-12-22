// No display, Shell or D-Bus: gjs -m tools/taskbar-sizes-test.js
import {COMPACT, NORMAL, barRestingRect, edgeHitZones, subtractBar, taskbarPlateOffset,
    taskbarTable} from '../lib/taskbarGeometry.js';
import {deskPillMetrics} from '../lib/deskPill.js';
import {taskbarDotGeometry, taskbarNumberGeometry} from '../lib/taskbarDots.js';
import {overflowFrame, overflowLayout} from '../lib/taskbarOverflow.js';

function equal(actual, expected, name) {
    if (JSON.stringify(actual) !== JSON.stringify(expected))
        throw new Error(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

function checkFrozen(value, name) {
    if (!Object.isFrozen(value))
        throw new Error(`${name} is mutable`);
    for (const [key, child] of Object.entries(value)) {
        if (typeof child === 'object')
            checkFrozen(child, `${name}.${key}`);
    }
}

for (const [sizes, name, expected] of [
    [NORMAL, 'Normal', [56, 48, 40, 64, 76, 68, 5, 32, 32, 64, 56, 48, 44, 2, 4, 20]],
    [COMPACT, 'Compact', [36, 32, 28, 36, 50, 48, 1, 8, 8, 36, 36, 32, 30, 0, 2, 14]],
]) {
    const {thickness, appButton, iconPlate, pitch, rowStart, sideLauncherHeight, sideLauncherMargin,
        dividerAWidth, dividerBWidth, phoneReserve, overflow, indicator} = sizes;
    equal([thickness, appButton, iconPlate, pitch, rowStart, sideLauncherHeight, sideLauncherMargin,
        dividerAWidth, dividerBWidth, phoneReserve, overflow.along, overflow.across, overflow.iconBox,
        indicator.offset, indicator.bounceOffset, indicator.bouncePeak], expected, name);
    equal([indicator.length, indicator.thickness, (thickness - appButton) / 2 - indicator.offset],
        [12, 2, 2], `${name} running line`);
    checkFrozen(sizes, name);
}
equal([NORMAL.launcherPill, NORMAL.phonePill, NORMAL.dividerBar, NORMAL.sideLauncherPill],
    [{width: 68, height: 40}, {width: 48, height: 40}, {width: 3, height: 21}, {width: 36, height: 62}],
    'Normal pills and divider');
equal([COMPACT.launcherPill, COMPACT.phonePill, COMPACT.dividerBar, COMPACT.sideLauncherPill],
    [{width: 48, height: 28}, {width: 32, height: 28}, {width: 2, height: 16}, {width: 26, height: 46}],
    'Compact pills and divider');
equal(NORMAL.windowTitle, {height: 48, paddingStart: 4, paddingEnd: 16, gap: 10, fontSize: 14, maxWidthEm: 11.43},
    'Normal window title');
equal(COMPACT.windowTitle, {height: 32, paddingStart: 2, paddingEnd: 12, gap: 6, fontSize: 13, maxWidthEm: 11.43},
    'Compact window title');
equal([NORMAL.attentionHop, COMPACT.attentionHop], [32, 24], 'Attention hop lifts');

const monitor = {x: -1280, y: 40, width: 1280, height: 800};
const largeMonitor = {x: 0, y: 0, width: 1536, height: 960};
for (const [setting, target, expected] of [
    ['auto', monitor, COMPACT], ['auto', largeMonitor, NORMAL],
    ['compact', monitor, COMPACT], ['compact', largeMonitor, COMPACT], ['normal', monitor, NORMAL],
]) {
    const settings = {get_string: key => {
        equal(key, 'bar-size', 'Size setting key');
        return setting;
    }};
    if (taskbarTable(settings, target) !== expected)
        throw new Error(`${setting} at ${target.width}×${target.height} chose the wrong table`);
}

for (const [scale, expectedThickness] of [[1, 56], [2, 112]]) {
    const thickness = NORMAL.thickness * scale;
    const bottom = barRestingRect(monitor, 'bottom', thickness);
    equal(bottom.y, 840 - expectedThickness, 'Bottom bar position');
    equal(barRestingRect(monitor, 'right', thickness).x, -expectedThickness, 'Side bar position');
    equal(subtractBar(monitor, bottom, 'bottom').height, 800 - expectedThickness, 'Bottom bar strut');
    const {appButton, pitch} = NORMAL;
    const targets = [{start: 0, end: appButton * scale, slotStart: -8 * scale, slotEnd: 56 * scale},
        {start: pitch * scale, end: (pitch + appButton) * scale, slotStart: 56 * scale, slotEnd: 120 * scale}];
    equal(edgeHitZones(targets, thickness), [{start: -8 * scale, end: 56 * scale}, {start: 56 * scale, end: 120 * scale}],
        'Edge hit zones');
}

for (const [sizes, expected] of [[NORMAL, [84, 78]], [COMPACT, [52, 50]]]) {
    equal([deskPillMetrics(sizes.deskPill, false).collapsedSlot, deskPillMetrics(sizes.deskPill, true).collapsedSlot],
        expected, 'Desk pill slots');
}
equal([COMPACT.deskPill.bottom.thickness, COMPACT.deskPill.side.thickness, COMPACT.deskPill.side.pill],
    [28, 26, 46], 'Compact desk follows the launcher dimensions');
equal((COMPACT.thickness - COMPACT.sideLauncherPill.width) / 2, 5, 'Side launcher and desk are centered');
equal(overflowLayout(5, 256, false, NORMAL.overflow).width, 224, 'Normal overflow width');
equal(overflowLayout(5, 256, true, COMPACT.overflow).height, 180, 'Compact overflow height');
equal(Math.round(overflowFrame(0, NORMAL.overflow.iconBox).ringRadius * 100), 1393, 'Normal overflow icon ring');
equal(Math.round(overflowFrame(0, COMPACT.overflow.iconBox).ringRadius * 100), 949, 'Compact overflow icon ring');
for (const [sizes, dot, badge] of [
    [NORMAL, {diameter: 12, ring: 1, x: 31, y: 5}, {x: 28, y: 29}],
    [COMPACT, {diameter: 8, ring: 1, x: 21, y: 3}, {x: 14, y: 16}],
]) {
    equal(taskbarDotGeometry(sizes.iconPlate, sizes.appButton, sizes.appButton, 1), dot, 'Notification dot');
    equal(taskbarNumberGeometry(sizes.iconPlate, sizes.appButton, sizes.appButton, 1, 'circle', 18, 16),
        badge, 'Shortcut badge');
}
for (const [scale, expectedDot, expectedBadge] of [
    [1, {diameter: 8, ring: 1, x: 21, y: 1}, {x: 18, y: 17}],
    [2, {diameter: 16, ring: 2, x: 42, y: 2}, {x: 36, y: 34}],
]) {
    const {iconPlate, appButton} = COMPACT;
    const offset = taskbarPlateOffset(COMPACT, 'bottom', scale);
    const dot = taskbarDotGeometry(iconPlate, appButton, appButton, scale);
    equal({...dot, x: dot.x + offset.x, y: dot.y + offset.y}, expectedDot, 'Compact shifted dot');
    const badge = taskbarNumberGeometry(iconPlate, appButton, appButton, scale, 'circle', 14 * scale, 12 * scale);
    equal({x: badge.x + offset.x, y: badge.y + offset.y}, expectedBadge, 'Compact shifted badge');
}
console.log('taskbar size tables, immutability, selection and geometry PASS');
