// No display, Shell, D-Bus or settings writes: gjs -m tools/overview-snap-test.js
import Gio from 'gi://Gio';

import {covered, halfPackBounds, halfSessionRegion, halfSetupPosition, snapAssistCandidates, snapRectsOverlap, snapZoneAt, snapZoneRects, visibleTiles} from '../lib/overviewSnap.js';

let checks = 0;
function assert(condition, message) {
    checks++;
    if (!condition)
        throw new Error(message);
}

for (const [monitorScale, scale, width, height] of [[1, 1, 2560, 1600], [1.667, 1, 1536, 960], [2, 2, 2560, 1600]]) {
    const area = {x: -width, y: 36 * scale, width, height: height - 84 * scale};
    const stripBottom = area.y + 120 * scale;
    const zones = snapZoneRects(area, stripBottom, scale);
    const inset = 16 * scale;
    const {y: top, height: span} = zones.left;
    const mid = top + Math.floor(span / 2);
    const bottom = top + span;
    const left = area.x, right = area.x + width;
    const center = left + width / 2;
    const targetAt = (x, y) => snapZoneAt(zones, x, y);
    const check = (value, message) => assert(value, `scale ${monitorScale}: ${message}`);

    check(zones.left.x === left && zones.left.width === inset && zones.right.x === right - inset &&
        zones.right.width === inset, 'strips track the work-area edges');
    check(top === stripBottom + 8 * scale && bottom === area.y + area.height, 'strip reserves the top of the work area');
    check(targetAt(left, top - 1) === null && targetAt(right - 1, bottom) === null, 'vertical bounds');
    check(targetAt(left - 1, mid) === null && targetAt(right, mid) === null, 'horizontal bounds');
    check(targetAt(left + inset, mid) === null && targetAt(right - inset - 1, mid) === null, 'center gutter is clear');
    check(targetAt(center, top) === null, 'center top never maximizes');
    check(targetAt(left, mid) === 'left' && targetAt(right - 1, mid) === 'right', 'half zones');
    check([top, top + 1, mid, bottom - 1].every(y =>
        targetAt(left, y) === 'left' && targetAt(right - 1, y) === 'right'), 'the entire armed strip selects the half');

    check(targetAt(left + 15 * scale, mid) === 'left' && targetAt(right - 15 * scale, mid) === 'right',
        'a hit at 15 dp arms without any drag history');
    check(targetAt(left + 17 * scale, mid) === null && targetAt(right - 17 * scale, mid) === null,
        'a hit at 17 dp is outside both strips');
    check(targetAt(right - inset, mid) === 'right' && snapZoneAt(null, left, mid) === null,
        'the right strip includes its start and unavailable zones stay inactive');
    const next = snapZoneRects({...area, x: right}, stripBottom, scale);
    check(snapZoneAt(next, right - 1, mid) === null && snapZoneAt(next, right, mid) === 'left',
        'each adjacent monitor owns its own strip at the boundary');
    check(snapZoneRects(area, -Infinity, scale).left.y === area.y &&
        snapZoneRects(area, bottom, scale) === null, 'absent strip and exhausted vertical span');

    const stageRect = {x: center + 19, y: area.y, width: Math.floor(width * 0.4), height: area.height};
    const originX = left + width * 0.15, originY = area.y + 145 * scale;
    const cardScale = 0.7;
    const bounds = halfPackBounds(stageRect, originX, originY, cardScale, scale);
    const near = (value, expected) => Math.abs(value - expected) < 1e-7;
    check(near(originX + bounds.x * cardScale, stageRect.x + 24 * scale) &&
        near(originY + bounds.y * cardScale, stageRect.y + 24 * scale) &&
        near(bounds.width * cardScale, stageRect.width - 48 * scale) &&
        near(bounds.height * cardScale, stageRect.height - 48 * scale),
    'pack bounds project back to a 24 dp inset in the half, including monitor offsets');
    check(bounds.y < 0 && originX + (bounds.x + bounds.width) * cardScale > left + width * 0.85,
        'pack bounds can extend beyond the top and side of the full card');
    const pillWidth = 251 * scale, pillHeight = 58 * scale;
    const reserved = halfPackBounds(stageRect, originX, originY, cardScale, scale, pillHeight);
    check(near((bounds.height - reserved.height) * cardScale, pillHeight + 40 * scale),
        'packing reserves the measured height and the scaled gap');
    const lowest = stageRect.y + 260 * scale;
    const placed = halfSetupPosition(stageRect, pillWidth, pillHeight, lowest, scale);
    check(placed.x === Math.round(stageRect.x + (stageRect.width - pillWidth) / 2) && placed.y === lowest + 40 * scale,
        'the row centers under the lowest slot');
    const halfBottom = stageRect.y + stageRect.height;
    check(halfSetupPosition(stageRect, pillWidth, pillHeight, halfBottom, scale).y === halfBottom - pillHeight - 8 * scale,
        'the row clamps to the half bottom with an 8 dp margin');
    check(halfSetupPosition(stageRect, pillWidth, pillHeight, null, scale).y === Math.round(stageRect.y + (stageRect.height - pillHeight) / 2),
        'an empty half vertically centers the row');
}

const left = {target: 'left', rect: {x: 0, y: 0, width: 450, height: 800}};
const topRight = {target: 'top-right', rect: {x: 450, y: 0, width: 450, height: 400}};
const bottomRight = {target: 'bottom-right', rect: {x: 450, y: 400, width: 450, height: 400}};
const floating = {rect: {x: 400, y: 90, width: 120, height: 150}};
const workArea = {x: 0, y: 0, width: 900, height: 800};
const right = {...left.rect, x: 450};
const topLeft = {...left.rect, height: 400};
const bottomLeft = {...topLeft, y: 400};
assert(snapRectsOverlap(left.rect, topLeft) && snapRectsOverlap(left.rect, bottomLeft) &&
    !snapRectsOverlap(topLeft, bottomLeft) && !snapRectsOverlap(left.rect, right),
'overlap measures shared area and leaves touching boundaries clear');
const fills = (rects, gap = 0) => covered(rects, workArea, gap);
assert(!fills([]) && !fills([left.rect, left.rect]), 'both sides are required');
assert(fills([left.rect, right]), 'two halves cover the desk');
assert(fills([topLeft, bottomLeft, right]), 'two quarters fill a side');
assert(!fills([topLeft, bottomRight.rect, topRight.rect], 10), 'a missing quarter leaves a side open');
assert(fills([topLeft, bottomLeft, topRight.rect, bottomRight.rect]), 'four quarters cover the desk');
const narrowRight = {...right, x: 545, width: 355};
const wideLeft = {...left.rect, width: 535};
assert(fills([wideLeft, narrowRight], 10) && !fills([wideLeft, narrowRight]), 'only the enabled divider allows a seam');
assert(!fills([{...wideLeft, width: 534}, narrowRight], 10), 'a seam wider than the divider fails');
assert(fills([{...topLeft, width: 540}, {...bottomLeft, width: 540}, narrowRight], 10),
    'inherited quarter widths meet the half within its divider inset');
assert(!fills([{...topLeft, width: 540}, bottomLeft, narrowRight], 10),
    'a quarter falling back to the midpoint leaves a gap across part of the desk');
assert(fills(visibleTiles([left, topRight, bottomRight, floating]).map(tile => tile.rect)),
    'shared boundaries do not occlude tiles');
assert(visibleTiles([floating, left, topRight, bottomRight]).map(tile => tile.target).join() === 'bottom-right',
    'floating window obscures the tiles it overlaps');
assert(visibleTiles([topRight, {...topRight}])[0] === topRight &&
    visibleTiles([topRight, {...topRight}]).length === 1, 'only the uppermost duplicate is visible');

const geometry = side => ({rect: side === 'left' ? left.rect : right});
assert(halfSessionRegion('left', [], geometry, 0).target === 'right' &&
    halfSessionRegion('right', [], geometry, 0).target === 'left', 'an anchor offers the opposite half');
assert(!halfSessionRegion('top-left', [], geometry, 0), 'quarters never start a half session');
assert(!halfSessionRegion('left', [{target: 'right', rect: right}], geometry, 0) &&
    !halfSessionRegion('left', [topRight, bottomRight], geometry, 0), 'a visible half or two quarters cover the region');
assert(halfSessionRegion('left', [topRight], geometry, 0)?.rect === right, 'a single quarter leaves the half available');
assert(halfSessionRegion('left', visibleTiles([floating, topRight, bottomRight]), geometry, 0)?.rect === right,
    'a tile behind a floating window does not count as visible coverage');
assert(!halfSessionRegion('left', [{target: 'right', rect: {...right, x: right.x + 5, width: right.width - 5}}],
    geometry, 10), 'coverage allows the divider gap');

const anchor = {}, minimized = {minimized: true}, oversized = {snappable: false};
const otherMonitor = {elsewhere: true}, hidden = {hidden: true};
const candidates = snapAssistCandidates([anchor, minimized, otherMonitor, oversized, hidden], anchor, [],
    window => !window.elsewhere, window => window.hidden);
assert(candidates.length === 2 && candidates[0] === minimized && candidates[1] === oversized,
    'candidate order is stable, minimized and unsnappable windows qualify');
assert(!snapAssistCandidates([anchor, hidden], anchor, [], () => true, window => window.hidden).length, 'a lone anchor has no suggestions');

// Load the same feature and geometry methods used by the Shell with display-free
// doubles for the frame conversion and work area.
const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const plain = name => new TextDecoder().decode(root.resolve_relative_path(name).load_contents(null)[1])
    .replace(/^import .*;\n/gm, '').replace(/^export /gm, '');

// A release can take the outline before its fade-in gets its first frame.
const {SnapZoneLayer} = new Function('GObject', 'St',
    `${plain('lib/overviewSnapLayer.js')}\nreturn {SnapZoneLayer};`)(
    {registerClass: klass => klass}, {Widget: class {}});
const outline = {opacity: 0, fading: true, remove_transition(name) {
    assert(name === 'opacity', 'handoff removes the fade-in');
    this.fading = false;
}};
const layer = Object.assign(new SnapZoneLayer(), {_outline: outline, remove_child(actor) {
    assert(actor === outline && actor.opacity === 255 && !actor.fading, 'the outline is fully visible before reparenting');
}});
assert(layer.takeOutline() === outline && !layer._outline, 'handoff transfers the outline out of the strip layer');

const area = {x: 0, y: 0, width: 1000, height: 800};
const Main = {layoutManager: {getWorkAreaForMonitor: () => area}};
const global = {workspace_manager: {get_active_workspace: () => ({})}};
const {WindowTilingFeature, minFrameSize} = new Function('Main', 'global', 'Mtk',
    `${plain('lib/windowResize.js')}\n${plain('features/windowTiling.js')}\nreturn {WindowTilingFeature, minFrameSize};`)(
    Main, global, {Rectangle: class { constructor(rect) { Object.assign(this, rect); } }});
const tiling = new WindowTilingFeature({}, {get_boolean: () => true});
Object.assign(tiling, {_enabled: true, _canTile: () => true, _monitorExists: index => index === 0});
Object.defineProperty(tiling, 'dividerGap', {value: 10});
let minimum = [true, 475, 770];
const window = {
    get_min_size: () => minimum,
    client_rect_to_frame_rect: rect => ({width: rect.width + 20, height: rect.height + 30}),
    get_work_area_for_monitor: () => area,
    located_on_workspace: () => false,
};
const min = minFrameSize(window);
assert(min.width === 495 && min.height === 800, 'minimum includes frame extents on both axes');
assert(tiling.canSnap(window, 'left', 0), 'minimum equal to the half fits');
assert(!tiling.canSnap(window, 'top-left', 0), 'minimum height is enforced for a quarter');
assert(!tiling.canSnap(window, 'left', 0, 0.4), 'minimum width is enforced at an inherited split');
minimum = [true, 581, 100];
assert(!tiling.canSnap(window, 'top-left', 0, 0.6), 'minimum width is enforced for a quarter at its split');
minimum = [false, 581, 800];
assert(tiling.canSnap(window, 'top-left', 0), 'an unspecified minimum imposes no constraint');
assert(!tiling.canSnap(window, 'left', 1) && !tiling.canSnap(window, 'full', 0), 'invalid monitor or target is rejected');
tiling._canTile = () => false;
assert(!tiling.canSnap(window, 'left', 0), 'existing resize eligibility is required');
print(`overview-snap: PASS (${checks} checks)`);
