// Display-free with the memory settings backend: tools/run-unit-tests.sh
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import {enableReducedMotionHold, holdReducedMotion, releaseReducedMotion, disableReducedMotionHold}
    from '../lib/reducedMotionHold.js';

if (GLib.getenv('GSETTINGS_BACKEND') !== 'memory' ||
    !Gio.SettingsBackend.get_default().constructor.name.includes('Memory'))
    throw new Error('The reduced-motion hold test requires the memory settings backend');

const animation = St.Settings.get();
const motion = new Gio.Settings({schema_id: 'org.gnome.desktop.a11y.interface'});
const {REDUCE, NO_PREFERENCE} = St.ReducedMotion;
let checks = 0;

function check(name, passed) {
    if (!passed)
        throw new Error(name);
    checks++;
}

for (const resolveFirst of [false, true]) {
    const label = resolveFirst ? 'resolved accessor' : 'unresolved accessor';
    if (resolveFirst)
        void animation.reducedMotion;
    enableReducedMotionHold();
    const seen = [];
    const notifyId = animation.connect('notify::reduced-motion', () => seen.push(animation.reducedMotion));
    try {
        holdReducedMotion();
        motion.set_string('reduced-motion', 'reduce');
        const {reducedMotion} = St.Settings.get();
        check(`${label}: reads stay at no preference during the flip`, animation.reducedMotion === NO_PREFERENCE &&
            animation.reduced_motion === NO_PREFERENCE && reducedMotion === NO_PREFERENCE);
        check(`${label}: apps see the real flip`, motion.get_string('reduced-motion') === 'reduce' &&
            animation.get_reduced_motion() === REDUCE);
        motion.set_string('reduced-motion', 'no-preference');
        releaseReducedMotion();
        check(`${label}: the flip and restore emit no Shell notification`, seen.length === 0);

        motion.set_string('reduced-motion', 'reduce');
        check(`${label}: a real change notifies once`, seen.length === 1 && seen[0] === REDUCE &&
            animation.reducedMotion === REDUCE && animation.reduced_motion === REDUCE);

        seen.length = 0;
        holdReducedMotion();
        motion.set_string('reduced-motion', 'no-preference');
        check(`${label}: reads stay at reduce during the flip`, animation.reducedMotion === REDUCE);
        motion.set_string('reduced-motion', 'reduce');
        releaseReducedMotion();
        check(`${label}: the opposite round trip also emits no Shell notification`,
            seen.length === 0 && animation.reducedMotion === REDUCE);

        holdReducedMotion();
        motion.set_string('reduced-motion', 'no-preference');
        releaseReducedMotion();
        check(`${label}: a change left in place is announced on release`,
            seen.length === 1 && seen[0] === NO_PREFERENCE && animation.reducedMotion === NO_PREFERENCE);

        seen.length = 0;
        holdReducedMotion();
        motion.set_string('reduced-motion', 'reduce');
        motion.set_string('reduced-motion', 'no-preference');
        disableReducedMotionHold();
        motion.set_string('reduced-motion', 'reduce');
        check(`${label}: disabling restores stock reads and notifications`,
            animation.reducedMotion === REDUCE && seen.at(-1) === REDUCE);
        motion.set_string('reduced-motion', 'no-preference');
        holdReducedMotion();
        check(`${label}: a hold has no effect while disabled`, animation.reducedMotion === NO_PREFERENCE);
    } finally {
        animation.disconnect(notifyId);
        disableReducedMotionHold();
        motion.set_string('reduced-motion', 'no-preference');
    }
}

print(`Reduced-motion hold: ${checks} checks PASS`);
