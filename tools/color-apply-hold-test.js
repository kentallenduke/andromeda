import {ColorApplyHold} from '../lib/colorApplyHold.js';

let checks = 0;
function check(name, passed) {
    if (!passed)
        throw new Error(name);
    checks++;
}

function fixture(shield = {locked: false, active: false}) {
    let now = 0;
    let changed = null;
    const timers = new Set();
    const applies = [];
    const schedule = (ms, callback) => {
        const timer = {at: now + ms, callback};
        timers.add(timer);
        return () => timers.delete(timer);
    };
    const timing = new ColorApplyHold(schedule, () => apply());
    const apply = bypass => {
        if (timing.requestApply(bypass))
            applies.push(now);
    };
    const startFade = (withManager = true) => timing.startFade(callback => {
        if (!withManager)
            return null;
        check('Each hold connects to the manager once', changed === null);
        changed = callback;
        return () => { changed = null; };
    });
    const advanceTo = end => {
        for (const timer of [...timers].sort((a, b) => a.at - b.at)) {
            if (timer.at <= end && timers.delete(timer)) {
                now = timer.at;
                timer.callback();
            }
        }
        now = end;
    };
    const beginExtraction = (background, replacing = false) => timing.beginExtraction(background, replacing, shield);
    const extract = (background, replacing) => {
        beginExtraction(background, replacing);
        if (timing.finishExtraction())
            apply();
    };
    const changeShield = (property, value = true) => {
        shield[property] = value;
        timing.shieldChanged(shield);
    };
    return {timing, apply, applies, startFade, advanceTo, beginExtraction, extract, changeShield,
        changed: () => changed?.(), cleanedUp: () => changed === null && !timers.size};
}

{
    const test = fixture();
    const first = test.startFade();
    test.extract(false);
    test.changed();
    test.advanceTo(50);
    const second = test.startFade();
    test.extract(false);
    test.apply();
    await first;
    test.advanceTo(200);
    test.changed();
    test.advanceTo(800);
    test.changed();
    test.advanceTo(1299);
    check('Both URI writes and another apply wait for the restarted fade', !test.applies.length);
    test.advanceTo(1300);
    await second;
    test.advanceTo(4000);
    check('The first changed signal on the restarted hold releases exactly one apply',
        test.applies.join() === '1300' && test.cleanedUp());
}

for (const changedAt of [null, 2500]) {
    const test = fixture();
    test.startFade(false);
    test.extract(false);
    test.advanceTo(50);
    const work = test.startFade(changedAt !== null);
    if (changedAt !== null) {
        test.advanceTo(changedAt);
        test.changed();
    }
    test.advanceTo(3049);
    check('The cap is measured from the last trigger', !test.applies.length);
    test.advanceTo(3050);
    await work;
    test.advanceTo(5000);
    check('The cap releases one apply with an absent or late manager',
        test.applies.join() === '3050' && test.cleanedUp());
}

{
    const test = fixture();
    const work = test.startFade();
    test.extract(false);
    test.changed();
    test.advanceTo(200);
    test.apply(true);
    await work;
    test.advanceTo(4000);
    check('A color-scheme apply bypasses the hold and consumes the queued apply',
        test.applies.join() === '200' && test.cleanedUp());
}

{
    const test = fixture();
    test.extract(true);
    test.changeShield('locked', false);
    test.advanceTo(5000);
    check('Background extraction waits without a timer before shield activation',
        !test.applies.length && test.cleanedUp());
    test.changeShield('active');
    test.advanceTo(5999);
    check('The shield gets its full 1000 ms before the apply', !test.applies.length);
    test.advanceTo(6000);
    check('Activation applies the latest background once', test.applies.join() === '6000' && test.cleanedUp());
}

{
    const test = fixture();
    test.extract(true);
    test.changeShield('locked');
    test.advanceTo(500);
    test.changeShield('active');
    test.advanceTo(999);
    check('locked-changed leaves the apply deferred for 1000 ms', !test.applies.length);
    test.advanceTo(1000);
    check('locked-changed releases one apply at 1000 ms even if active-changed follows',
        test.applies.join() === '1000' && test.cleanedUp());
}

for (const [state, shield] of [
    ['already locked', {locked: true, active: false}],
    ['already active', {locked: false, active: true}],
    ['absent', null],
]) {
    const test = fixture(shield);
    test.extract(true);
    check(`Background extraction applies immediately when the shield is ${state}`,
        test.applies.join() === '0' && test.cleanedUp());
}

{
    const test = fixture();
    test.extract(true);
    test.changeShield('active');
    test.advanceTo(500);
    test.apply();
    test.advanceTo(1500);
    test.changeShield('locked');
    test.advanceTo(3000);
    check('An earlier apply clears the deferral and cancels the shield delay',
        test.applies.join() === '500' && test.cleanedUp());
}

{
    const test = fixture();
    test.beginExtraction(true);
    test.changeShield('active');
    test.advanceTo(1000);
    check('A shield activation during extraction lets the result apply when ready',
        !test.applies.length && test.timing.finishExtraction());
    test.apply();
    test.changeShield('active', false);
    test.beginExtraction(false);
    test.extract(true, true);
    check('A background refresh replacing foreground extraction keeps its apply', test.applies.join() === '1000,1000');
}

{
    const test = fixture();
    const work = test.startFade();
    test.apply();
    test.extract(true);
    test.changeShield('active');
    test.timing.cancel();
    await work;
    test.advanceTo(4000);
    check('Disable resolves the hold and drops both scheduled applies', !test.applies.length && test.cleanedUp());
}

print(`Color apply hold: ${checks} checks PASS`);
