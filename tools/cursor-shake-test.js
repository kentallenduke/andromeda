import assert from 'node:assert/strict';

import {CursorShake, shouldDisableCursorShake} from '../lib/cursorShake.js';

const shake = new CursorShake();
assert.equal(shake.reverse(0), null);
assert.equal(shake.active, false);
assert.deepEqual(shake.trigger(100, true), {scale: 2, duration: 200});
assert.equal(shake.holdUntil, 600);
assert.equal(shake.trigger(150, true), null);
for (let i = 1; i <= 12; i++)
    assert.deepEqual(shake.reverse(100 + 80 * i), {scale: 2 + 0.25 * i, duration: 120});
assert.equal(shake.scale, 5, 'twelve reversals after the trigger reach the 5x cap');
assert.equal(shake.reverse(1140), null);
assert.equal(shake.holdUntil, 1640, 'reversals extend the hold even at the cap');
assert.equal(shake.shrink(1639), null);
assert.deepEqual(shake.shrink(1640), {scale: 1, duration: 300});
assert.equal(shake.active, true, 'cursor is still enlarged during shrink');
assert.deepEqual(shake.reverse(1720), {scale: 5, duration: 120}, 'a reversal interrupts shrink');
assert.deepEqual(shake.shrink(2220), {scale: 1, duration: 300});
shake.reset();
assert.equal(shake.active, false);
assert.equal(shake.holdUntil, null);

assert.deepEqual(shake.trigger(3000, false), {scale: 5, duration: 0});
assert.equal(shake.reverse(3400), null);
assert.equal(shake.shrink(3899), null);
assert.deepEqual(shake.shrink(3900), {scale: 1, duration: 0});

for (const [shakeValue, wiggleValue, expected] of [
    [null, true, true],
    [null, null, false],
    [null, false, false],
    [true, true, false],
    [false, true, false],
]) {
    const values = {'cursor-shake-enabled': shakeValue, 'magic-pointer-wiggle': wiggleValue};
    const settings = {get_user_value: key => values[key] === null ? null : {get_boolean: () => values[key]}};
    assert.equal(shouldDisableCursorShake(settings), expected, `migration with shake=${shakeValue}, wiggle=${wiggleValue}`);
}

console.log('Cursor shake: growth, hold, shrink, reduced motion and upgrade PASS');
