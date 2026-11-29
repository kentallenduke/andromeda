// No display or Shell needed: gjs -m tools/galaxy-test.js
import {createStars, starPosition} from '../prefsGalaxy.js';

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

for (const animated of [true, false]) {
    const stars = createStars(animated);
    assert(stars.length === (animated ? 1000 : 220), 'star count');
    assert(JSON.stringify(stars.slice(0, 5)) === JSON.stringify(createStars(animated).slice(0, 5)),
        'the first five stars repeat with the fixed seed');
    for (const star of stars) {
        const {x, y} = starPosition(star, 1);
        assert(Number.isFinite(x) && Number.isFinite(y) && Math.hypot(x, y) <= 1.1,
            'a tilted star lies within 1.1 R');
    }
    const core = stars.filter(star => star.core).length / stars.length;
    assert(Math.abs(core - 0.18) < 0.02, `core fraction ${core} is near 18%`);
    print(`${animated ? 'animated' : 'static'}: ${stars.length} stars, ${(core * 100).toFixed(1)}% core; seed and bounds PASS`);
}
