import GObject from 'gi://GObject';
import St from 'gi://St';

const NAMES = ['reducedMotion', 'reduced_motion', 'reduced-motion'];

// Spec 20 flips the user's reduced-motion key for 150 ms so GTK4 apps reload their CSS.
// The Shell must not see that: reads keep the user's value and the notify is stopped.
let settings = null;
let notifyId = 0;
let held = null;
let saved = null;
let last = null;

function onNotify() {
    const value = held ?? settings.get_reduced_motion();
    if (value === last)
        GObject.signal_stop_emission_by_name(settings, 'notify::reduced-motion');
    last = value;
}

// Connect before any other listener: handlers run in connection order.
export function enableReducedMotionHold() {
    // GNOME 50's St.Settings has no reduced-motion; hold and release stay no-ops there.
    if (typeof St.Settings.prototype.get_reduced_motion !== 'function')
        return;
    settings = St.Settings.get();
    last = settings.get_reduced_motion();
    notifyId = settings.connect('notify::reduced-motion', onNotify);
}

export function holdReducedMotion() {
    if (!settings || held !== null)
        return;
    const value = held = settings.get_reduced_motion();
    const proto = St.Settings.prototype;
    saved = NAMES.map(name => Object.getOwnPropertyDescriptor(proto, name));
    for (const name of NAMES)
        Object.defineProperty(proto, name, {configurable: true, get: () => value});
}

export function releaseReducedMotion() {
    if (held === null)
        return;
    held = null;
    const proto = St.Settings.prototype;
    NAMES.forEach((name, i) => {
        delete proto[name];
        if (saved[i])
            Object.defineProperty(proto, name, saved[i]);
    });
    saved = null;
    // A real change during the hold reaches listeners now.
    if (settings.get_reduced_motion() !== last)
        settings.notify('reduced-motion');
}

export function disableReducedMotionHold() {
    releaseReducedMotion();
    if (notifyId)
        settings.disconnect(notifyId);
    notifyId = 0;
    settings = null;
}
