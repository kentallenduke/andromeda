// Run with gjs -m tools/launch-feedback-test.js.
import {activationFeedback, hopFrame, launchState, launchTarget} from '../lib/launchFeedback.js';

function equal(actual, expected, label) {
    if (JSON.stringify(actual) !== JSON.stringify(expected))
        throw new Error(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

for (const [action, hasWindows, focused, kind] of [
    ['click', false, false, 'launch'],
    ['shortcut', false, false, 'launch'],
    ['click', true, false, 'hop'],
    ['shortcut', true, false, 'hop'],
    ['shortcut', true, true, 'dip'],
    ['click', true, true, 'nothing'],
    ['new-window', true, true, 'launch'],
    ['new-window', false, false, 'launch'],
]) {
    equal(activationFeedback({action, hasWindows, focused}), kind, `${action}, windows=${hasWindows}, focus=${focused}`);
}

equal(launchState('started', 'delay'), 'waiting', 'the delay exposes the ring');
equal(launchState('started', 'splash'), 'started', 'a splash before the delay cannot consume the launch');
equal(launchState('waiting', 'splash'), 'waiting', 'a splash after the delay leaves the ring up');
equal(launchState('waiting', 'stopped'), 'waiting', 'STOPPED requires a preceding STARTING');
equal(launchState('waiting', 'stopped', {ringShown: true, wasStarting: true}), 'closing', 'startup stopped');
for (const event of ['mapped', 'existing-focus', 'failed', 'timeout']) {
    equal(launchState('started', event), 'ended', `${event} before the delay`);
    equal(launchState('waiting', event, {ringShown: true}), 'closing', `${event} after the ring appears`);
    equal(launchState('waiting', event, {ringShown: true, animate: false}), 'ended', `${event} with reduced motion`);
}
for (const reason of ['disable', 'lock', 'session change']) {
    for (const state of ['started', 'waiting', 'closing'])
        equal(launchState(state, 'cancel', {ringShown: true}), 'ended', `${reason} during ${state}`);
}
equal(launchState('closing', 'closed'), 'ended', 'exit finished');
equal(launchState('ended', 'delay'), 'ended', 'a late event cannot revive the launch');

const slot = (name, visible = true) => ({name, _slot: {visible}});
const app = slot('combined app');
const first = slot('first window');
const second = slot('second window');
const overflow = slot('overflow');
let titled = false;
const selectWindow = (combined, window) => titled ? window : combined;
const target = window => launchTarget(app, window, selectWindow, overflow);
equal(target(null), app, 'closed app uses the icon-only button');
equal(target(first), app, 'combined mode uses the app icon');
titled = true;
equal(target(first), first, 'labeled mode targets the window selected for activation');
equal(target(second), second, 'a new window from a specific button stays on that button');
equal(target(null), app, 'a closed app keeps its icon-only button in labeled mode');
equal(target(second), second, 'a mapped window can take over a closed app’s ring');
titled = false;
equal(target(second), app, 'changing back to combined resolves the same launch to the app icon');
app._slot.visible = false;
app._overflowed = true;
equal(target(first), overflow, 'an overflowed app uses the shelf overflow button');
equal(launchTarget(app, null, selectWindow, null), null, 'no overflow button is available');

const sample = (time, overrides = {}) => hopFrame(time, {
    kind: 'launch', fromPress: false, fromScale: 1, fromLift: 0, lift: 8, ...overrides,
});
equal(sample(0), {scale: 1, lift: 0}, 'rest');
equal(sample(77), {scale: 0.86, lift: 0}, 'dip');
equal(sample(211), {scale: 1.05, lift: 8}, 'normal peak');
equal(sample(211, {lift: 4}), {scale: 1.05, lift: 4}, 'compact peak');
equal(sample(346), {scale: 1, lift: -1.5}, 'overshoot');
equal(sample(480), {scale: 1, lift: 0}, 'settled');
const press = {fromPress: true, fromScale: 0.92, fromLift: 2};
equal(sample(0, press), {scale: 0.92, lift: 2}, 'handoff keeps the last painted transform');
if (sample(77, press).scale <= press.fromScale)
    throw new Error('a click skips the initial dip');
equal(sample(100, {kind: 'dip'}), {scale: 0.88, lift: 0}, 'focused shortcut dips without moving');
equal(sample(260, {kind: 'dip'}), {scale: 1, lift: 0}, 'focused shortcut settles');
