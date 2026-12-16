import {buttonSide, buttonSides, moveButtons} from '../lib/buttonLayout.js';

const packaged = 'appmenu:minimize,maximize,close';
const cases = [
    [packaged, 'right', 'close,minimize,maximize,appmenu:', packaged],
    ['appmenu:close', 'right', 'close,appmenu:', 'appmenu:close'],
    ['', 'right', '', ''],
    ['menu,close', 'left', 'close,menu:', 'menu:close'],
    ['menu,custom:icon,spacer', 'right', 'menu,custom:icon,spacer', 'menu,custom:icon,spacer'],
    ['menu,minimize,custom:icon,close,spacer,maximize', 'right',
        'close,minimize,maximize,menu,custom:icon,spacer', 'menu,custom:icon,spacer,minimize,maximize,close'],
    ['close,menu:spacer,maximize', 'left', 'close,maximize,menu:spacer', 'menu:spacer,maximize,close'],
    ['menu,maximize:spacer', 'left', 'maximize,menu:spacer', 'menu:spacer,maximize'],
    ['menu:minimize,spacer', 'right', 'minimize,menu:spacer', 'menu:spacer,minimize'],
    ['minimize:maximize', 'left', 'minimize,maximize:', ':minimize,maximize'],
    ['close,close:minimize,close', 'left', 'close,minimize:', ':minimize,close'],
];
for (const [layout, side, left, right] of cases) {
    if (buttonSide(layout) !== side || moveButtons(layout, 'left') !== left || moveButtons(layout, 'right') !== right)
        throw new Error(`Unexpected side or move for ${JSON.stringify(layout)}`);
}
for (const [layout, left, right] of [
    [packaged, false, true],
    ['appmenu:close', false, true],
    ['close,minimize,maximize:', true, false],
    ['minimize:close', true, true],
    ['', false, false],
    ['menu,close', true, false],
]) {
    const sides = buttonSides(layout);
    if (sides.left !== left || sides.right !== right)
        throw new Error(`Unexpected button presence for ${JSON.stringify(layout)}`);
}
for (const layout of [packaged, 'appmenu:close']) {
    if (moveButtons(moveButtons(layout, 'left'), 'right') !== layout)
        throw new Error(`Right → Left → Right did not restore ${layout}`);
}
print('button layout: PASS (side, button presence, token order and round trips)');
