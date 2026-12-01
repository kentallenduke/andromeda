// No display, Shell or D-Bus: gjs -m tools/app-drawer-reorder-test.js
import {cascadeDuration, edgeScrollDirection, iconCenterAtPoint, slotAtPoint} from '../lib/drawerReorder.js';

function equal(actual, expected, message) {
    if (actual !== expected)
        throw new Error(`${message}: expected ${expected}, got ${actual}`);
}

// Two tall rows of different pitches, laid out in RTL with a partial last row.
const cells = [
    {x1: 102, y1: 0, x2: 204, y2: 128},
    {x1: 0, y1: 0, x2: 102, y2: 128},
    {x1: 102, y1: 128, x2: 204, y2: 270},
    {x1: 0, y1: 128, x2: 102, y2: 270},
    {x1: 102, y1: 270, x2: 204, y2: 401},
];
equal(slotAtPoint(cells, 101, 112, 0, 0), 1, 'Large Text keeps this point in the first row');
equal(slotAtPoint(cells, 102, 112, 0, 0), 0, 'the physical right slot comes first in RTL');
equal(slotAtPoint(cells, 102, 112, 0, 16), 2, 'scrolling across a row boundary changes the slot');
equal(slotAtPoint(cells, 2, 12, 100, 258), 4, 'both adjustment offsets apply');
equal(slotAtPoint(cells, 102, 112, 0, 158), 4, 'the last row uses the actual second row pitch');
equal(slotAtPoint(cells, 101, 270, 0, 0), -1, 'an empty cell in the last row has no target');
equal(slotAtPoint(cells, 100, -1, 0, 0), -1, 'above the grid has no target');
equal(slotAtPoint(cells, 204, 128, 0, 0), -1, 'outside the last column has no target');
const partial = [null, ...cells.slice(1)];
equal(slotAtPoint(partial, 102, 112, 0, 0), -1, 'a cell awaiting allocation has no target');
equal(slotAtPoint(partial, 101, 112, 0, 0), 1, 'laid-out cells keep their indices during a build');

const centers = [{x: 150, y: 45}, null, {x: 150, y: 165}];
equal(iconCenterAtPoint(centers, 188, 45, 38), 0, 'the folder target includes its boundary');
equal(iconCenterAtPoint(centers, 178, 73, 38), -1, 'a point inside the square but outside the circle is a slot');
equal(iconCenterAtPoint(centers, 50, 45, 38), -1, 'missing or ineligible centers are skipped');
equal(iconCenterAtPoint(centers, 150, 89, 76), 0, 'overlapping circles choose the nearer center');

equal(cascadeDuration(1, 4, 6), 300, 'same row has the base duration');
equal(cascadeDuration(1, 7, 6), 350, 'the next row adds 50 ms');
equal(cascadeDuration(18, 4, 6), 450, 'upward cascades use absolute row distance');

equal(edgeScrollDirection(100, 31, 300, 500, 1), -1, 'top edge scrolls up');
equal(edgeScrollDirection(100, 32, 300, 500, 1), 0, 'outside the top edge band is neutral');
equal(edgeScrollDirection(100, 468, 300, 500, 1), 1, 'bottom edge scrolls down');
equal(edgeScrollDirection(100, -8, 300, 500, 1), -1, '8 dp above the view is allowed');
equal(edgeScrollDirection(100, 509, 300, 500, 1), 0, 'beyond the bottom buffer is neutral');
equal(edgeScrollDirection(-9, 499, 300, 500, 1), 0, 'beyond the side buffer is neutral');
equal(edgeScrollDirection(100, 61, 600, 1000, 2), -1, 'edge width follows the theme scale');

print('App drawer reorder tests passed');
