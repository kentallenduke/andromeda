import {BANNER_DECAY, NotificationBannerTimer, notificationBannerBudget} from '../lib/notificationBannerTimer.js';

const normal = 1;
const high = 2;
const critical = 3;
let failures = 0;

function check(label, condition) {
    if (!condition)
        failures++;
    print(`${condition ? 'PASS' : 'FAIL'}: ${label}`);
}

function fixture() {
    let now = 0;
    let nextId = 0;
    let expired = null;
    const pending = new Map();
    const clock = {
        now: () => now,
        add: (delay, callback) => {
            if (pending.size)
                throw new Error('More than one timer source');
            pending.set(++nextId, {at: now + delay, callback});
            return nextId;
        },
        remove: id => pending.delete(id),
    };
    return {
        clock,
        timer: new NotificationBannerTimer(() => { expired = now; }, clock),
        get expired() { return expired; },
        get pending() { return pending.size; },
        advance(to) {
            const entry = pending.entries().next().value;
            if (entry && entry[1].at <= to) {
                const [id, {at, callback}] = entry;
                now = at;
                pending.delete(id);
                callback();
            }
            now = to;
        },
    };
}

{
    const f = fixture();
    f.timer.restart({paused: false, budget: BANNER_DECAY});
    f.advance(2000);
    f.timer.sync(true, BANNER_DECAY);
    f.advance(12000);
    check('hover cancels the source and preserves its remaining time', f.pending === 0 && f.expired === null);
    f.timer.sync(false, BANNER_DECAY);
    f.advance(14999);
    check('paused wall time does not consume the remaining budget', f.expired === null);
    f.advance(15000);
    check('expires after the remaining 3000 ms', f.expired === 15000);
}

{
    const f = fixture();
    f.timer.restart({paused: false, budget: BANNER_DECAY});
    f.advance(4900);
    f.timer.sync(true, BANNER_DECAY);
    f.advance(9000);
    f.timer.sync(false, BANNER_DECAY);
    f.advance(9499);
    check('resume applies a 500 ms minimum when only 100 ms remained', f.expired === null);
    f.advance(9500);
    check('resume minimum expires after 500 ms', f.expired === 9500);
}

{
    const f = fixture();
    f.timer.restart({paused: false, budget: BANNER_DECAY});
    f.advance(1000);
    f.timer.restart({paused: false, budget: BANNER_DECAY, minimum: true});
    f.advance(5999);
    check('an on-screen update restarts the full 5000 ms', f.expired === null);
    f.advance(6000);
    check('updated banner expires 5000 ms after the update', f.expired === 6000);
}

const budget = waiting => notificationBannerBudget(normal, waiting, critical);
check('no queue or a lower-urgency queue leaves the full decay',
    budget(undefined) === BANNER_DECAY && budget(0) === BANNER_DECAY);
for (const [waiting, deadline] of [[normal, 1000], [high, 500], [critical, 150]]) {
    const f = fixture();
    f.timer.restart({paused: false, budget: BANNER_DECAY});
    f.advance(150);
    f.timer.sync(false, budget(waiting));
    f.advance(deadline);
    check(`queue urgency ${waiting} expires from post at ${deadline} ms`, f.expired === deadline);
}

{
    const f = fixture();
    f.timer.restart({paused: false, budget: BANNER_DECAY});
    f.advance(2000);
    f.timer.restart({paused: true, budget: BANNER_DECAY, minimum: true});
    f.timer.sync(true, budget(critical));
    f.advance(4000);
    check('critical queue pressure remains paused during hover or reply focus', f.expired === null && f.pending === 0);
    f.timer.sync(false, budget(critical));
    f.advance(4499);
    check('an updated and resumed banner keeps the 500 ms minimum under queue pressure', f.expired === null);
    f.advance(4500);
    check('critical queue pressure takes effect after the minimum', f.expired === 4500);
}

{
    const f = fixture();
    f.timer.restart({paused: false, budget: BANNER_DECAY, minimum: true});
    f.advance(100);
    f.timer.sync(false, budget(critical));
    f.advance(499);
    check('the update itself establishes a 500 ms minimum under queue pressure', f.expired === null);
    f.advance(500);
    check('critical replacement runs when the update minimum ends', f.expired === 500);
}

{
    const f = fixture();
    f.timer.restart({paused: true, budget: BANNER_DECAY});
    f.advance(3000);
    f.timer.stop();
    f.timer.sync(false, BANNER_DECAY);
    f.advance(20000);
    check('disable during pause leaves no source and ignores later hover or focus changes',
        f.pending === 0 && f.expired === null && !f.timer.running);
}

if (failures)
    throw new Error(`${failures} banner checks failed`);
