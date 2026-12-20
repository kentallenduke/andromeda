// No display, Shell, D-Bus or settings writes: gjs -m tools/desks-overview-test.js
import {deskNameContents, deskNameWidth} from '../lib/deskNameGeometry.js';

const assert = (condition, message = 'assertion failed') => {
    if (!condition)
        throw new Error(message);
};
assert.equal = (actual, expected, message = `expected ${expected}, got ${actual}`) => assert(actual === expected, message);

for (const scale of [1, 5 / 3, 2]) {
    const card = Math.round(90 * scale), text = Math.round(32 * scale);
    const rest = deskNameWidth(card, text, 0, scale, 8);
    const hovered = deskNameWidth(card, text, 1, scale, 8);
    assert.equal(rest, text + Math.round(20 * scale));
    assert.equal(hovered, rest + Math.round(28 * scale));
    for (const outset of [6, 8]) {
        assert.equal(deskNameWidth(card, 2 * card, 0, scale, outset), card);
        assert.equal(deskNameWidth(card, 2 * card, 1, scale, outset), card + 2 * Math.round(outset * scale));
    }
    for (const growth of [0, 0.5, 1]) {
        const pill = deskNameWidth(card, text, growth, scale, 8);
        const ltr = deskNameContents(card, pill, growth, scale, false);
        const rtl = deskNameContents(card, pill, growth, scale, true);
        assert(Object.values(ltr).every(Number.isInteger) && Object.values(rtl).every(Number.isInteger),
            'pills, labels and pencils stay on whole pixels');
        if (growth === 1) {
            assert(Math.abs(ltr.pillX + pill - ltr.pencilX - ltr.pencilSize - 8 * scale) <= 1, 'pencil ~8 dp inside the end');
            assert(Math.abs(rtl.pencilX - rtl.pillX - 8 * scale) <= 1, 'RTL pencil ~8 dp inside the start');
        }
        assert.equal(ltr.labelWidth, text, 'the label keeps its text width through the growth');
        assert.equal(ltr.pencilX - ltr.labelX - ltr.labelWidth, Math.round(4 * scale));
        assert.equal(rtl.labelX - rtl.pencilX - rtl.pencilSize, Math.round(4 * scale));
    }
}
print('desk-name geometry: PASS (rest, hover, caps, RTL, whole pixels at 1/1.667/2)');
