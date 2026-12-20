// No display, Shell or session bus: gjs -m tools/panel-overflow-test.js
import {panelOverflow, pillPlacement} from '../lib/panelOverflow.js';

let checks = 0;
function check(name, widths, spacing, dots, available, neverHide, expected) {
    const actual = [...panelOverflow(widths, spacing, dots, available, neverHide)].sort((a, b) => a - b);
    if (JSON.stringify(actual) !== JSON.stringify(expected))
        throw new Error(`${name}: ${JSON.stringify(actual)} != ${JSON.stringify(expected)}`);
    checks++;
}
check('everything fits', [80, 40, 60], 4, 40, 188, new Set([0]), []);
check('dots are not reserved when everything fits', [80, 40, 60], 4, 40, 190, new Set([0]), []);
check('one hidden', [80, 40, 60], 4, 40, 168, new Set([0]), [2]);
check('several hidden', [80, 40, 60, 50], 4, 40, 124, new Set([0]), [1, 2, 3]);
check('Quick Settings alone is wider than the space', [180, 40, 60], 4, 40, 100, new Set([0]), [1, 2]);
check('Quick Settings is the only item', [180], 4, 40, 100, new Set([0]), []);
check('protected item can be away from the edge', [40, 80, 60], 4, 40, 124, new Set([1]), [0, 2]);
check('items collapse past a protected inner item', [80, 45, 60, 50], 4, 40, 180, new Set([3]), [1, 2]);
check('protected items at both ends stay visible', [80, 40, 60, 50], 4, 40, 222, new Set([0, 3]), [2]);
check('protected items alone are wider than the space', [90, 40, 60, 80], 4, 40, 160, new Set([0, 3]), [1, 2]);
check('zero-width items take no spacing', [80, 0, 40, 0], 4, 40, 124, new Set([0]), []);
check('zero-width items never hide', [80, 0, 40, 0, 60], 4, 40, 124, new Set([0]), [2, 4]);
check('empty bar', [], 4, 40, 0, new Set(), []);
check('invisible bar', [0, 0], 4, 40, 0, new Set(), []);
check('no protected item', [40, 60], 4, 40, 40, new Set(), [0, 1]);
check('zero available space', [80, 40, 60], 4, 40, 0, new Set([0]), [1, 2]);
check('shorter title restores all items', [80, 40, 20], 4, 40, 168, new Set([0]), []);
for (const rtl of [false, true]) {
    const barOrder = ['media', 'tray', 'notifications', 'quickSettings'];
    const visualOrder = rtl ? barOrder.toReversed() : barOrder;
    const outerFirst = rtl ? visualOrder : visualOrder.toReversed();
    const widths = {media: 120, tray: 40, notifications: 40, quickSettings: 80};
    check(`${rtl ? 'RTL' : 'LTR'} hides nearest the workspace button`,
        outerFirst.map(item => widths[item]), 4, 40, 212, new Set([outerFirst.indexOf('quickSettings')]), [3]);
}
function checkPill(name, args, expected) {
    const actual = pillPlacement(args);
    if (JSON.stringify(actual) !== JSON.stringify(expected))
        throw new Error(`${name}: ${JSON.stringify(actual)} != ${JSON.stringify(expected)}`);
    checks++;
}
checkPill('pill centered with room to spare',
    {left: 200, right: 1000, rightNow: 1000, center: 600, long: 240, short: 120},
    {form: 'long', x: 480, width: 240});
checkPill('pill rounds centered position to whole px',
    {left: 200, right: 1000, rightNow: 1000, center: 600, long: 241, short: 120},
    {form: 'long', x: 480, width: 241});
checkPill('pill pushed left by the tray',
    {left: 200, right: 650, rightNow: 650, center: 600, long: 240, short: 120},
    {form: 'long', x: 410, width: 240});
checkPill('pill long form exactly touching both limits',
    {left: 200, right: 440, rightNow: 440, center: 600, long: 240, short: 120},
    {form: 'long', x: 200, width: 240});
checkPill('pill switches to short when long no longer fits',
    {left: 200, right: 439, rightNow: 439, center: 600, long: 240, short: 120},
    {form: 'short', x: 319, width: 120});
checkPill('pill short form starts at left with no room',
    {left: 200, right: 250, rightNow: 250, center: 600, long: 240, short: 120},
    {form: 'short', x: 200, width: 120});
checkPill('pill with rightNow smaller than right stays short and follows rightNow',
    {left: 200, right: 500, rightNow: 430, center: 600, long: 240, short: 120},
    {form: 'short', x: 310, width: 120});
checkPill('pill with rightNow smaller than right keeps long when both fit and follows rightNow',
    {left: 200, right: 700, rightNow: 650, center: 600, long: 240, short: 120},
    {form: 'long', x: 410, width: 240});
checkPill('pill with rightNow larger than right uses final right for form and follows rightNow',
    {left: 200, right: 430, rightNow: 500, center: 600, long: 240, short: 120},
    {form: 'short', x: 380, width: 120});
checkPill('pill with rightNow larger than right keeps long when both fit and follows rightNow',
    {left: 200, right: 650, rightNow: 700, center: 600, long: 240, short: 120},
    {form: 'long', x: 460, width: 240});

print(`Panel overflow: ${checks} checks PASS`);
