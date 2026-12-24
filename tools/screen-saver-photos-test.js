import {ClotheslineMotion, PHOTO_FADE, PHOTO_HOLD, PRINTS, SPRING_STEP, SceneFade, choosePhotoLayer, clamp,
    clockDigits, clockMinute, driftAngle, driftCanRecycle, driftX, driftY, isDay, overlapFontSize, photoHoldDone,
    photoOrder, photoPadding, photoZoom, sag}
    from '../lib/screenSaver/photoMotion.js';

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

function near(actual, expected, message) {
    assert(Math.abs(actual - expected) < 1e-8, `${message}: expected ${expected}, got ${actual}`);
}

assert(clockDigits(clockMinute(0), false) === '0000', 'midnight is padded in 24-hour format');
assert(clockDigits(clockMinute(0), true) === '1200', 'midnight is 12 in 12-hour format');
assert(clockDigits(clockMinute(21.5), true) === ' 930', 'single-digit hours have no leading zero');
assert(clockDigits(clockMinute(21.5), false) === '2130', '24-hour format keeps four digits');
assert(clockDigits(clockMinute(12 + 1 / 60), true) === '1201', 'noon keeps hour 12');
assert(clockMinute(24) === 0, 'clock wraps at midnight');
assert(isDay(6.5) && !isDay(17.5), 'day colors switch at the mockup hours');

for (const [width, height] of [[1280, 1024], [1536, 960], [2520, 1080], [960, 1536]]) {
    const size = overlapFontSize(width, height);
    const halfWidth = size * 0.62 / 2;
    const halfHeight = size * 0.72 / 2;
    const rotated = Math.sin(1.6 * Math.PI / 180) * halfHeight;
    assert(width * (0.68 + 0.009) + 2 * halfWidth + rotated < width, 'four digits fit with sway and rotation');
}

near(PHOTO_HOLD, 30, 'full-size photo hold');
near(PHOTO_FADE, 0.5, 'half-second crossfade');
near(photoZoom(0), 1.015, 'initial photo scale');
near(photoZoom(6), 1.066, 'photo zoom stays linear');
near(photoZoom(60), photoZoom(9), 'photo zoom stops after nine seconds');

function readPass(order, bad = null) {
    const attempted = [];
    let candidate = order.next();
    while (!candidate.done && candidate.value !== null) {
        attempted.push(candidate.value);
        candidate = order.next(candidate.value !== bad);
    }
    return {attempted, done: candidate.done};
}

const files = Array.from({length: 16}, (_, i) => i + 1);
const many = photoOrder(files, () => 0.99);
assert(readPass(many).attempted.join() === files.join(), 'the first pass goes beyond twelve photos');
assert(readPass(many).attempted.join() === files.join(), 'the next pass visits the whole folder again');

const draws = [0.99, 0.99, 0, 0.99];
const failing = photoOrder(['a', 'b', 'c'], () => draws.shift() ?? 0.99);
assert(readPass(failing).attempted.join() === 'a,b,c', 'each file gets a first attempt');
assert(readPass(failing, 'b').attempted.join() === 'b,a,c', 'a failure does not make the last photo repeat');
assert(readPass(failing).attempted.join() === 'a,c', 'a failed file is left out of later passes');
assert(readPass(photoOrder(['bad'], () => 0), 'bad').done, 'a pass with no decodable photos ends the order');

const one = photoOrder(['a'], () => 0);
assert(readPass(one).attempted.join() === 'a' && readPass(one).attempted.join() === 'a', 'a single file can be read each pass');
const two = photoOrder(['a', 'b'], () => 0);
assert(readPass(two).attempted.join() === 'b,a' && readPass(two).attempted.join() === 'b,a', 'two files alternate across passes');

const portrait = {image: {width: 2, height: 3}};
const secondPortrait = {image: {width: 3, height: 4}};
const landscape = {image: {width: 3, height: 2}};
assert(choosePhotoLayer(null, portrait).portrait === portrait, 'the first portrait waits for a pair');
assert(choosePhotoLayer(portrait, null).photos[0] === portrait, 'one portrait displays alone at the end of a pass');
assert(choosePhotoLayer(portrait, landscape).portrait === portrait, 'a landscape leaves the portrait available to pair');
const pair = choosePhotoLayer(portrait, secondPortrait);
assert(!pair.portrait && pair.photos[0] === portrait && pair.photos[1] === secondPortrait, 'two portraits display together');
assert(!photoHoldDone(29, 0, true), 'a ready layer waits out the current hold');
assert(!photoHoldDone(30, 0, false), 'a late layer leaves the current photo showing');
assert(photoHoldDone(31, 0, true), 'a late layer can show as soon as it is ready');
assert(!photoHoldDone(120, 0, false), 'one layer stays visible indefinitely');

for (const scale of [1, 1.6666667, 2]) {
    const size = 233;
    const pixels = Math.ceil(size * scale);
    const {texels, inset} = photoPadding(size, pixels, scale);
    assert(Number.isInteger(texels) && texels >= 1, 'padding uses whole source texels');
    assert(inset * scale >= 1, 'each side has at least one physical pixel of padding');
    const padded = size + 2 * inset;
    near(padded * pixels / (pixels + 2 * texels), size, 'the photo keeps its size');
    near(-inset + padded * texels / (pixels + 2 * texels), 0, 'the photo keeps its position');
}

const cardWidth = 37;
const wrap = (62 * 1.18 + cardWidth + 7) / 1.15;
const beforeWrap = driftX(wrap - 0.001, 62, 1, cardWidth);
const afterWrap = driftX(wrap + 0.001, 62, 1, cardWidth);
assert(beforeWrap < -cardWidth, 'the card leaves the left edge before wrapping');
assert(afterWrap > 100, 'the card wraps past the right edge');
assert(!driftCanRecycle(false, Infinity, afterWrap, cardWidth, 24, 0, 100), 'initial offscreen cards have not wrapped');
assert(driftCanRecycle(false, beforeWrap, afterWrap, cardWidth, 24, 0, 100), 'a wrapped card can take a spare');
assert(driftCanRecycle(true, afterWrap, 104, cardWidth, 24, 0, 100), 'a wrapped card can wait offscreen for a spare');
assert(!driftCanRecycle(true, 104, 100.1, cardWidth, 24, 1, 100), 'a visible rotated corner closes the replacement window');
assert(!driftCanRecycle(false, beforeWrap, 99, cardWidth, 24, 0, 100), 'a tick that skips past the offscreen window cannot recycle');
near(driftY(0, 0, 52), 32.5, 'drift vertical placement');
near(driftAngle(10, 0, 0.68, 24), 27.42, 'triangles turn continuously');

const fade = new SceneFade(1.5, progress => clamp(progress, 0, 1));
near(fade.value(0, 0), 0, 'initial palette appears immediately');
near(fade.value(2, 1), 0, 'palette fades from its current value');
near(fade.value(2.75, 0), 0.5, 'reversing a palette fade is continuous');
near(fade.value(3.5, 0), 0.25, 'reverse fade advances from its midpoint');
near(fade.value(4.25, 0), 0, 'reverse fade settles');
near(fade.value(4.25, 1, false), 1, 'a still frame updates the palette without advancing scene time');

near(sag(0, 0), 9, 'top line starts at the mockup anchor');
near(sag(0, 50), 14.11, 'top line sag at its midpoint');
near(sag(1, 100), 35.215, 'bottom line includes its sloped endpoint');

function simulate(rate, wind) {
    const motion = new ClotheslineMotion(123);
    let strongest = 0;
    for (let i = 0; i <= 8 * rate; i++) {
        motion.step(40 + i / rate, wind);
        strongest = Math.max(strongest, motion.gust);
        for (let j = 0; j < PRINTS.length; j++)
            assert(Math.abs(motion.tilt(j)) <= 24, 'print has bounded perspective tilt');
    }
    return {motion, strongest};
}

const thirty = simulate(30, 'Breezy');
const sixty = simulate(60, 'Breezy');
assert(thirty.strongest > simulate(30, 'Calm').strongest, 'calm gusts are weaker');
assert(thirty.strongest < simulate(30, 'Windy').strongest, 'windy gusts are stronger');
for (const [row, x] of PRINTS)
    near(thirty.motion.offset(row, x), sixty.motion.offset(row, x), 'rope motion is independent of tick rate');
PRINTS.forEach((_, i) => {
    near(thirty.motion.swing(i), sixty.motion.swing(i), 'print swing is independent of tick rate');
    near(thirty.motion.tilt(i), sixty.motion.tilt(i), 'print tilt is independent of tick rate');
});
for (const row of [0, 1]) {
    near(thirty.motion.offset(row, 0), 0, 'left rope anchor stays put');
    near(thirty.motion.offset(row, 100), 0, 'right rope anchor stays put');
}

const delayed = new ClotheslineMotion(123);
assert(delayed.step(40, 'Windy') === 2, 'first tick starts with two spring steps');
assert(delayed.step(40 + SPRING_STEP / 2, 'Windy') === 0, 'fractional steps accumulate');
assert(delayed.step(40 + SPRING_STEP, 'Windy') === 1, 'the accumulated time yields one fixed step');
assert(delayed.step(40.9, 'Windy') === 60, 'a delayed tick is capped at 60 steps');
assert(delayed.step(55, 'Windy') === 2, 'a long pause resets the spring clock');
assert(Number.isFinite(delayed.swing(0)), 'spring remains finite after a dropped tick');

print('screen-saver photo motion tests passed');
