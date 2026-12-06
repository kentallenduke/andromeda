// No display or Shell needed: gjs -m tools/galaxy-test.js
import {createStars, starPosition} from '../prefsGalaxy.js';
import {CAPTIONS, GalaxySim, HOME_CAPTION} from '../lib/galaxySim.js';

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
        assert(Number.isFinite(star.z), 'every star has a thickness');
    }
    const core = stars.filter(star => star.core).length / stars.length;
    assert(Math.abs(core - 0.18) < 0.02, `core fraction ${core} is near 18%`);
    // The layout from before z existed (spec 37 Rev 25: z has its own stream).
    const old = [[0.214265, 1.223482, 0.880452, 1.885895, 2.35936, 1.359951],
        [0.024629, 0.875991, 0.516048, 0.851383, 0.257617, 1.184328]];
    stars.slice(0, 2).forEach((star, i) => {
        const now = [star.radius, star.angle, star.alpha, star.size, star.phase, star.rate];
        assert(now.every((value, k) => Math.abs(value - old[i][k]) < 1e-5), `star ${i} kept its place`);
    });
    print(`${animated ? 'animated' : 'static'}: ${stars.length} stars, ${(core * 100).toFixed(1)}% core; seed and bounds PASS`);
}

const DT = 1 / 60;
const pair = () => [new GalaxySim(), new GalaxySim()].map(sim => {
    sim.setSize(800, 600);
    return sim;
});
const run = (sims, seconds) => {
    for (let t = 0; t < seconds; t += DT)
        sims.forEach(sim => sim.step(DT));
};
const maxOffset = (a, b) => {
    let max = 0;
    for (let i = 0; i < a.x.length; i++)
        max = Math.max(max, Math.hypot(a.x[i] - b.x[i], a.y[i] - b.y[i]));
    return max;
};

{
    const [sim, twin] = pair();
    run([sim, twin], 2);
    sim.pointerDown(420, 280, 0);
    sim.pointerUp(420, 280, 50);
    run([sim, twin], DT);
    assert(maxOffset(sim, twin) > 20, 'a click pushes stars away');
    run([sim, twin], 8 / 6 + 0.1);
    assert(maxOffset(sim, twin) < 0.5, 'a supernova springs back');
    print('supernova springs back PASS');
}

{
    const [sim, twin] = pair();
    run([sim, twin], 2);
    const near = sim.stars.findIndex((_, i) => Math.hypot(sim.x[i] - 400, sim.y[i] - 300) > 30 &&
        Math.hypot(sim.x[i] - 400, sim.y[i] - 300) < 60);
    sim.pointerDown(400, 300, 0);
    run([sim, twin], 2.4);
    assert(sim.hole && sim.cursor === 'none', 'holding still makes a black hole');
    assert(sim._pull[near] > 0.5, `a star near the hole is pulled in (${sim._pull[near]})`);
    assert(sim.caption === CAPTIONS.hold, 'the caption says to hold on');
    run([sim, twin], 0.5);
    assert(sim.caption === CAPTIONS.letGo, 'at full mass the caption says let go');
    sim.pointerUp(400, 300, 2900);
    assert(!sim._hole && sim.cursor === 'grab', 'letting go ends the hole');
    run([sim, twin], DT * 6);
    assert(maxOffset(sim, twin) > 50, 'the stars burst out');
    run([sim, twin], 8 / 3.2 + 0.1);
    assert(maxOffset(sim, twin) < 0.5, 'every star is back in orbit after the burst');
    print('black hole pulls, bursts and settles PASS');
}

{
    const [sim, twin] = pair();
    run([sim, twin], 6);
    assert(sim.caption === HOME_CAPTION, 'the hint gives way to the home caption');
    sim.key('m', true);
    assert(sim.colliding, 'M starts the collision');
    const captions = [];
    let seconds = 0;
    while (sim.colliding && seconds < 17) {
        sim.step(DT);
        seconds += DT;
        if (captions[captions.length - 1] !== sim.caption)
            captions.push(sim.caption);
    }
    assert(!sim.colliding && Math.abs(seconds - 16.5) < 0.05, `the collision ends at 16.5 s (${seconds.toFixed(2)})`);
    assert(JSON.stringify(captions) === JSON.stringify([CAPTIONS.approach, CAPTIONS.merger, '', HOME_CAPTION]),
        `collision captions: ${JSON.stringify(captions)}`);
    // The twin never stepped: same orbit clock, so Andromeda must be exactly back where it was.
    twin.step(0);
    assert(maxOffset(sim, twin) < 0.5, `Andromeda settles back (${maxOffset(sim, twin).toFixed(2)} px)`);
    print('collision runs, captions and settles back PASS');
}

{
    const [sim] = pair();
    run([sim], 2);
    for (let i = 0; i < 200; i++) {
        sim.scroll(i % 3 === 0 ? 3 : -2, i % 2 === 0, (i * 97) % 800, (i * 53) % 600);
        const limit = 0.46 * 600 * sim.zoom;
        assert(sim.zoom >= 0.6 && sim.zoom <= 8, 'zoom stays within 0.6-8');
        assert(Math.abs(sim.panX) <= limit + 1e-6 && Math.abs(sim.panY) <= limit + 1e-6, 'pan stays within R x zoom');
    }
    sim.resetView();
    run([sim], 0.7);
    assert(Math.abs(sim.zoom - 1) < 1e-6 && Math.abs(sim.panX) < 1e-6 && Math.abs(sim.incl - Math.acos(0.45)) < 1e-6,
        'reset eases the camera home');
    print('zoom bounds and reset PASS');
}

{
    const [sim] = pair();
    sim.setMotion(false);
    sim.step(0);
    sim.pointerDown(400, 300, 0);
    sim.pointerUp(400, 300, 10);
    sim.key('m', true);
    assert(sim._bursts.length === 0 && !sim.colliding, 'reduced motion: no supernova or collision');
    sim.pointerDown(400, 300, 0);
    sim.pointerMove(500, 300, 20);
    sim.pointerUp(500, 300, 30);
    assert(sim.spin !== 0 && sim._spinVel === 0, 'reduced motion: drag turns the disc without coasting');
    print('reduced motion PASS');
}

{
    // Review fixes (spec 37 Rev 25 "Robustness").
    const [sim] = pair();
    run([sim], 6);
    sim.key('m', true);
    run([sim], 1);
    sim.pointerDown(100, 100, 0);
    sim.setMotion(false);
    sim.step(0);
    assert(!sim.colliding && !sim.hole && sim._bursts.length === 0 && sim.caption === HOME_CAPTION && sim.cursor === 'grab',
        'turning animations off drops the collision and any hold');
    sim.pointerUp(100, 100, 10);

    const [pinch] = pair();
    run([pinch], 2);
    pinch.pinchBegin(400, 300);
    pinch.pinch(2, 500, 300);
    assert(Math.abs(400 + pinch.panX - 500) < 1e-6, 'a pinch keeps the core under its moving midpoint');

    pinch.zoom = 8;
    pinch.panX = 3000;
    pinch.setSize(600, 500);
    assert(pinch.panX <= 0.46 * 500 * 8 + 1e-6, 'a smaller view re-clamps pan');

    const [click] = pair();
    run([click], 2);
    click.pointerDown(400, 300, 0);
    click.pointerUp(420, 300, 30);
    assert(click._bursts.length === 0 && click.spin !== 0, 'a release past 6 px is a drag, not a click');
    click.pointerDown(400, 300, 100);
    click.pointerUp(405, 300, 130);
    assert(click._bursts.length === 1, 'a release within 6 px is a click');

    const [keyHold] = pair();
    run([keyHold], 2);
    keyHold.key('space', true);
    run([keyHold], 1);
    assert(keyHold._hole, 'holding Space makes a black hole at the center');
    keyHold.cancelKeyHold();
    assert(!keyHold._hole && !keyHold._keyHold && keyHold._bursts.length === 1, 'losing focus releases a Space hole');
    print('review fixes PASS');
}

{
    // Second review round.
    const [sim] = pair();
    run([sim], 2);
    sim.zoom = 3;
    sim.incl = 1;
    sim.pointerDown(300, 300, 1000);
    sim.pointerUp(300, 300, 1050);
    sim.pointerDown(302, 300, 1200);
    sim.pointerMove(360, 300, 1250);
    sim.pointerUp(360, 300, 1300);
    assert(!sim._reset, 'a tap and then a drag is not a double-click');
    sim.pointerDown(300, 300, 2000);
    sim.pointerUp(300, 300, 2050);
    sim.pointerDown(303, 300, 2200);
    sim.pointerUp(303, 300, 2250);
    assert(sim._reset, 'two taps are a double-click');

    run([sim], 0.2);
    const midway = [sim.zoom, sim.incl];
    sim.setMotion(false);
    assert(sim.zoom === midway[0] && sim.incl === midway[1], 'reduced motion keeps a half-done reset where it is');

    const [shrink] = pair();
    run([shrink], 2);
    shrink.zoom = 8;
    shrink.panX = 2000;
    shrink.resetView();
    shrink.setSize(300, 200);
    shrink.step(DT);
    assert(Math.abs(shrink.panX) <= 0.46 * 200 * shrink.zoom + 1e-6, 'a running reset re-clamps pan to the new size');

    const [pinch] = pair();
    run([pinch], 2);
    pinch.pinchBegin(400, 300);
    pinch.pinch(1, 450, 300);
    run([pinch], 0.5);
    assert(Math.abs(pinch.panX - 50) < 1e-6, 'pan holds still during a pinch');
    pinch.pinchEnd();

    const [keys] = pair();
    run([keys], 2);
    keys.key('space', true);
    run([keys], 1);
    keys.pointerDown(100, 100, 0);
    keys.cancelKeyHold();
    assert(!keys._hole, 'focus loss releases a Space hole even with a button down');
    print('second review fixes PASS');
}
