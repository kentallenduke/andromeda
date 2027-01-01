// No display, Shell, D-Bus or settings writes: gjs -m tools/desks-windows-test.js
import {deskStripOffset, fitWindowRectsInBounds, orderTiledWindows} from '../lib/deskLayout.js';

let checks = 0;
const assert = (condition, message) => {
    checks++;
    if (!condition)
        throw new Error(message);
};
assert(deskStripOffset(-4, 0, 120, 134, 8) === 5, 'the strip leaves 9 px on both sides');
assert(deskStripOffset(-4, 0, 120, 135, 8) === 6, 'an odd pixel leaves gaps of 10 and 9 px');
assert(deskStripOffset(-4, 0, 120, 125, 8) === -3, 'the names keep 8 px of clearance in a tight layout');
assert(deskStripOffset(-8, 0, 240, 268, 16) === 10, 'scale 2 leaves 18 px on both sides');

{
    const left = {tile: 'left', x: 0, y: 0};
    const right = {tile: 'right', x: 800, y: 0};
    const floating = {tile: null, x: 200, y: 200};
    const first = {tile: null, x: 300, y: 200};
    const minimized = {...left, minimized: true};
    const pair = [right, left];
    const orderedPair = orderTiledWindows(pair);
    assert(orderedPair.items[0] === left && orderedPair.items[1] === right && pair[0] === right,
        'right-first creation order makes left-first slots without mutating the input');
    const run = orderTiledWindows([first, right, floating, minimized, left]);
    assert(run.items.every((item, index) => item === [first, left, right, floating, minimized][index]) &&
        run.keepWithNext.join() === 'false,true,false,false,false',
    'the pair moves together at the earliest tile and preserves the other windows’ relative order');

    // Review 73 Rev 9 C: tiling accepts frames 1 px off; the order and links follow the tile, not the frame.
    const highRight = {...right, y: -1};
    const offset = orderTiledWindows([highRight, left]);
    assert(offset.items[0] === left && offset.items[1] === highRight && offset.keepWithNext.join() === 'true,false',
        'a right half 1 px higher still follows the left half on the same row');
    // Review 73 Rev 9 C: narrowing must keep a complete packing with linked tiles.
    const mixed = [{width: 800, height: 600}, {width: 1275, height: 1348}, {width: 1275, height: 1348},
        {width: 1275, height: 674}];
    for (let width = 500; width <= 2600; width += 7) {
        const slots = fitWindowRectsInBounds(mixed, {x: 0, y: 0, width, height: Math.round(width * 0.62)},
            {keepWithNext: [false, true, true, false]});
        assert(slots.every(Boolean), `every preview keeps a slot with linked tiles at card width ${width}`);
    }
    const topLeft = {...left, tile: 'top-left'};
    const topRight = {...right, tile: 'top-right'};
    const bottomLeft = {...left, tile: 'bottom-left', y: 400};
    const bottomRight = {...right, tile: 'bottom-right', y: 400};
    const tie = {...topLeft};
    const quarters = orderTiledWindows([bottomRight, tie, bottomLeft, topRight, topLeft]);
    assert(quarters.items.every((item, index) => item === [tie, topLeft, topRight, bottomLeft, bottomRight][index]) &&
        quarters.keepWithNext.join() === 'true,true,false,true,false', 'quarters order by row then column, linked only within a row');
    for (const items of [[floating, left], [right, minimized]]) {
        const ordered = orderTiledWindows(items);
        assert(ordered.items === items && !ordered.keepWithNext.some(Boolean),
            'a lone active tile leaves creation order unchanged');
    }
}

for (const scale of [1, 2]) {
    const [slot] = fitWindowRectsInBounds([{width: 720, height: 720}],
        {x: 0, y: 0, width: 75 * scale, height: 100 * scale},
        {scale: 1 / scale, padding: 0});
    assert(slot && slot.width >= 72 * scale && slot.x >= 0 && slot.x + slot.width <= 75 * scale,
        'a narrow half fits its only preview without a trailing gap');
}
const overviewBounds = {x: 0, y: 0, width: 1920, height: 1080};
const windows = Array.from({length: 60}, () => ({width: 320, height: 240}));
const slots = fitWindowRectsInBounds(windows, overviewBounds, {headerHeight: 16});
assert(slots.length === windows.length && slots.every(Boolean) && new Set(slots.map(slot => slot.y)).size > 5,
    'all 60 previews with headers fit across more than five rows');

const squares = Array.from({length: 6}, () => ({width: 100, height: 100}));
const balanced = fitWindowRectsInBounds(squares, {x: 0, y: 0, width: 350, height: 220});
assert(JSON.stringify(balanced) === JSON.stringify([48, 122].flatMap(y =>
    [76, 150, 224].map(x => ({x, y, width: 50, height: 50})))),
'two centered rows balance three previews each at the maximum height');

const narrowCard = {x: 0, y: 0, width: 200, height: 220};
const unlinked = fitWindowRectsInBounds(squares.slice(0, 3), narrowCard);
const linked = fitWindowRectsInBounds(squares.slice(0, 3), narrowCard, {keepWithNext: [false, true, false]});
assert(unlinked[0].y === unlinked[1].y && unlinked[1].y < unlinked[2].y &&
    linked[0].y < linked[1].y && linked[1].y === linked[2].y && linked[1].x < linked[2].x,
'the pair starts a new row together when only its first preview fits after a floating window');
const tallCard = {...narrowCard, height: 320};
const [firstTile, secondTile] = fitWindowRectsInBounds(squares.slice(0, 2), tallCard, {keepWithNext: [true, false]});
assert(firstTile?.y === secondTile?.y && firstTile?.x < secondTile?.x && firstTile.width === 64,
    'the two previews shrink to fit together even when separate rows could hold larger previews');

const smallCard = {x: 0, y: 0, width: 800, height: 600};
const frame = {width: 800, height: 600};
const validPair = fitWindowRectsInBounds([frame, frame], smallCard);
for (const invalid of [{width: 800, height: 0}, {width: 0, height: 600}, {width: -800, height: 600},
    {width: 800, height: -600}, {width: Infinity, height: 600}, {width: 800, height: NaN}, null]) {
    const mixed = fitWindowRectsInBounds([frame, invalid, frame], smallCard);
    assert(validPair.every(Boolean) && JSON.stringify(mixed) === JSON.stringify([validPair[0], null, validPair[1]]),
        'invalid frames keep a null slot and leave both valid previews in place');
}
assert(fitWindowRectsInBounds([{width: 800, height: 0}], smallCard)[0] === null,
    'a card with only invalid frames has no previews');

const crowded = Array.from({length: 600}, () => ({width: 320, height: 240}));
const partial = fitWindowRectsInBounds(crowded, smallCard);
assert(partial.length === crowded.length &&
    partial.slice(0, 143).every(slot => slot?.width === 32 && slot.height === 24) &&
    partial.slice(143).every(slot => slot === null), 'the minimum-height pass leaves a null suffix when the card fills');

const [thin] = fitWindowRectsInBounds([{width: 1, height: 1200}], overviewBounds);
assert(thin?.width === 1 && thin.height === 984, 'very narrow windows keep their one-pixel width');
print(`desks-windows: ${checks} checks passed`);
