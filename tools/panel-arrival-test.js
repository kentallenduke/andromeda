// No display, Shell or session bus: gjs -m tools/panel-arrival-test.js
import {arrivalDelay, dropTranslation, outerSlotNeighbors, panelSlotProgress, slotWidth, withClosingSlots,
    DROP_DURATION, SLOT_DURATION} from '../lib/panelArrival.js';

let checks = 0;
function check(name, actual, expected) {
    if (actual !== expected)
        throw new Error(`${name}: ${actual} != ${expected}`);
    checks++;
}

for (const direction of ['LTR', 'RTL']) {
    check(`${direction} slot starts closed`, slotWidth(0, 31, 4), 0);
    check(`${direction} slot rounds width and spacing together`, slotWidth(0.5, 31, 4), 18);
    check(`${direction} slot opens to the full width and spacing`, slotWidth(1, 31, 4), 35);
}
check('first arrival starts immediately', arrivalDelay(0), 0);
check('second arrival staggers by 50 ms', arrivalDelay(1), 50);
check('third arrival staggers by another 50 ms', arrivalDelay(2), 100);
check('drop starts above the bar', dropTranslation(0, 36, 6), -36);
check('drop holds for 150 ms', dropTranslation(150, 36, 6), -36);
check('fall accelerates toward the slot', Math.round(dropTranslation(275, 36, 6)), -31);
check('fall reaches the overshoot at 400 ms', dropTranslation(400, 36, 6), 6);
check('rebound eases toward the final position', Math.round(dropTranslation(525, 36, 6)), 1);
check('drop ends at 650 ms', DROP_DURATION, 650);
check('drop ends at rest', dropTranslation(650, 36, 6), 0);
check('drop stays at rest', dropTranslation(800, 36, 6), 0);
check('scaled drop starts one allocated bar height above', dropTranslation(0, 72, 12), -72);
check('scaled drop uses the scaled overshoot', dropTranslation(400, 72, 12), 12);

const fullGap = slotWidth(1, 31, 4);
const halfGap = slotWidth(0.5, fullGap, 0);
check('gap starts at full width with spacing', fullGap, 35);
check('gap shrinks in whole pixels including spacing', halfGap, 18);
check('closed gap leaves no spacing', slotWidth(0, fullGap, 0), 0);
check('an interrupted arrival closes from the width it reached', slotWidth(0.5, halfGap, 0), 9);
check('reopen starts at the last gap width', slotWidth(0, 31, 4, halfGap), 18);
check('reopen grows from that width', slotWidth(0.5, 31, 4, halfGap), 27);
check('reopen can finish at a changed natural width', slotWidth(1, 41, 4, halfGap), 45);
check('the Focus slot starts from the last painted gap', slotWidth(panelSlotProgress(0), 31, 4, halfGap), 18);
check('the Focus slot is still moving at the end of a spec 98 slot', panelSlotProgress(200) < 1, true);
check('the Focus slot reaches its final width after 250 ms', panelSlotProgress(SLOT_DURATION), 1);

const previous = ['outer', 'middle', 'inner', 'clock'];
const order = (children, closing, last = previous) => withClosingSlots(children, last,
    new Map(closing.map(child => [child, {outerNeighbors: outerSlotNeighbors(previous, child)}]))).join();
check('removed item follows its former outer sibling', order(['new', 'outer', 'inner', 'clock'], ['middle']),
    'new,outer,middle,inner,clock');
check('a later layout can recover a removed slot from its captured neighbors',
    order(['new', 'outer', 'inner', 'clock'], ['middle'], ['new', 'outer', 'inner', 'clock']),
    'new,outer,middle,inner,clock');
check('outermost removed item keeps its gap at the edge', order(['middle', 'inner', 'clock'], ['outer']),
    previous.join());
check('adjacent removals keep their positions even after the anchor is gone',
    order(['new', 'clock'], ['inner', 'middle', 'outer']), 'outer,middle,inner,new,clock');
check('a hidden child keeps its place in the current order',
    order(['outer', 'inner', 'clock', 'middle'], ['middle']), 'outer,inner,clock,middle');
check('closed gaps are removed from the layout order', order(['outer', 'inner', 'clock'], []), 'outer,inner,clock');
print(`Panel arrivals: ${checks} checks PASS (slot width, stagger, drop, and closing gaps)`);
