// No display, shell or D-Bus: gjs -m tools/label-marquee-test.js
import {marqueeMotion} from '../lib/labelMarqueeMath.js';

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

const ltr = marqueeMotion(150, 90, 1, false);
assert(ltr.distance === 180, 'scroll exactly one text width and a third of the slot');
assert(ltr.duration === 6000, 'scroll at 30 dp per second');
assert(ltr.delay === 2000 && ltr.repeatCount === 0, 'QS waits two seconds and plays one iteration');
assert(ltr.direction === -1, 'LTR scrolls left');
const rtl = marqueeMotion(300, 180, 2, true);
assert(rtl.distance === 360 && rtl.duration === ltr.duration, 'scale 2 doubles the distance and speed');
assert(rtl.direction === 1 && rtl.delay === ltr.delay, 'RTL scrolls right after the same wait');
const media = marqueeMotion(152, 98, 1, false, true);
assert(media.distance === 152 + 98 / 3 && media.duration === 6156, 'use the full fractional gap and round milliseconds');
assert(media.delay === 0 && media.repeatCount === -1, 'media starts immediately and repeats');

print('Label marquee: distance, timing, scale, direction and iterations PASS');
