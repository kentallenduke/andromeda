// No display, Shell or session bus: gjs -m tools/focus-test.js
import * as Model from '../lib/focusModel.js';
import * as Progress from '../lib/focusProgress.js';

const {SECOND, MINUTE, ENDING_TIME, clampDuration, stepDuration, clampBreak, stepBreak, FocusModel, FocusDnd,
    timerSchedule, focusStrings, focusAction, focusVisible, digitalTime, durationText, focusAllowsSource, pomodoroNextText} = Model;
let checks = 0;
const assert = (value, message) => { if (!value) throw new Error(message); checks++; };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const near = (a, b) => Math.abs(a - b) < 1e-9;
const fractions = [0, 0.01, 0.25, 0.5, 0.97, 1];
{
    const {stadiumPath} = Progress;
    const noon = -Math.PI / 2;
    for (const fraction of fractions) {
        assert(same(stadiumPath(24, 24, 1, fraction), fraction === 0 ? [] : [
            {type: 'arc', x: 12, y: 12, radius: 11, start: noon, end: noon + fraction * 2 * Math.PI},
        ]), `a square ring follows the original circle at fraction ${fraction}`);
    }
    for (const [width, height] of [[32, 24], [24, 32]]) {
        assert(stadiumPath(width, height, 1, 0).length === 0, 'zero progress has no outline');
        for (const [fraction, endX, endY] of [[0.25, width - 1, height / 2], [0.5, width / 2, height - 1], [1, width / 2, 1]]) {
            const [start, ...segments] = stadiumPath(width, height, 1, fraction);
            assert(same(start, {type: 'move', x: width / 2, y: 1}), 'the stadium path starts at top center');
            let {x, y} = start;
            let length = 0;
            for (const segment of segments) {
                if (segment.type === 'arc') {
                    const {radius, start: from, end: to} = segment;
                    assert(radius === 11 && to > from && near(x, segment.x + radius * Math.cos(from)) &&
                        near(y, segment.y + radius * Math.sin(from)), 'each clockwise arc continues at the tangent');
                    x = segment.x + radius * Math.cos(to);
                    y = segment.y + radius * Math.sin(to);
                    length += radius * (to - from);
                } else {
                    assert(segment.type === 'line' && (near(x, segment.x) || near(y, segment.y)),
                        'each straight segment follows the horizontal or vertical edge');
                    length += Math.hypot(segment.x - x, segment.y - y);
                    ({x, y} = segment);
                }
            }
            assert(near(x, endX) && near(y, endY) && near(length, fraction * (16 + 22 * Math.PI)),
                `the ${width}×${height} path covers ${fraction} of the inset perimeter clockwise`);
        }
    }
    assert(same(stadiumPath(32, 24, 1, -1), []) && same(stadiumPath(32, 24, 1, 2), stadiumPath(32, 24, 1, 1)),
        'the stadium clamps elapsed fractions');
    assert(stadiumPath(32, 0, 1, 0.5).length === 0, 'an empty ring allocation has no outline');
}
for (const [radius, lobes, depth] of [[84, 9, 0.08], [65.5, 7, 0.12]]) {
    const points = Progress.cookiePoints(radius, lobes, depth);
    const inner = radius * (1 - depth);
    const radii = points.map(([x, y]) => Math.hypot(x, y));
    assert(radii.every(r => r >= inner - 1e-9 && r <= radius + 1e-9) &&
        near(Math.min(...radii), inner) && near(Math.max(...radii), radius),
    'cookie reaches both radial limits and stays between them');
}
assert(Progress.cookiePoints(72.5).every(([x, y], i) => {
    const angle = i * Math.PI / 180;
    const r = 72.5 * (1 - 0.08 * (1 - Math.cos(9 * angle)) / 2);
    return x === r * Math.sin(angle) && y === -r * Math.cos(angle);
}), 'shared cookie preserves every original Up next sample');
for (const scale of [1, 2]) {
    const radius = 168 * 0.47 * scale, amplitude = 2.5 * scale, wavelength = 22 * scale, taper = 10 * scale;
    for (const [start, end] of [[0, 0.01], [0.35, 4.25], [0, 2 * Math.PI]]) {
        const points = Progress.wavyArcPoints(radius, start, end, amplitude, wavelength, taper);
        assert(points.every(([x, y], i) => {
            const angle = start + (end - start) * i / (points.length - 1);
            const r = Math.hypot(x, y);
            return near(x, r * Math.sin(angle)) && near(y, -r * Math.cos(angle)) &&
                r >= radius - amplitude - 1e-9 && r <= radius + amplitude + 1e-9;
        }), 'wave covers precisely the requested angle and stays within its amplitude');
        assert(near(Math.hypot(...points[0]), radius) && near(Math.hypot(...points.at(-1)), radius),
            'wave starts and ends exactly at the ring radius');
        const arcLength = (end - start) * radius;
        if (arcLength > 2 * taper) {
            const samples = points.map((point, i) => [Math.hypot(...point) - radius, arcLength * i / (points.length - 1)]);
            assert(samples.some(([offset]) => offset > amplitude * 0.95) && samples.some(([offset]) => offset < -amplitude * 0.95),
                'long wave arcs reach both sides of the amplitude');
            assert(samples.every(([offset, s]) => {
                const fullOffset = amplitude * Math.sin(2 * Math.PI * s / wavelength);
                return Math.min(s, arcLength - s) >= taper ? near(offset, fullOffset)
                    : Math.abs(offset) <= Math.abs(fullOffset) + 1e-9;
            }), 'wave reaches full amplitude after a taper at each end');
        }
    }
    for (const fraction of [0, 0.5, 0.95]) {
        const track = Progress.dialTrackAngles(radius, fraction, 8 * scale);
        assert(near((track.start - fraction * 2 * Math.PI) * radius, 8 * scale) &&
            near((2 * Math.PI - track.end) * radius, 8 * scale), 'dial track keeps two 8dp gaps');
    }
    assert(!Progress.dialTrackAngles(radius, 0.99, 8 * scale) && !Progress.dialTrackAngles(radius, 1, 8 * scale),
        'dial hides the track when no arc remains between the gaps');
}
for (const [value, expected] of [[-100, 1], [0, 1], [1, 1], [25, 25], [300, 300], [999, 300], [NaN, 25]])
    assert(clampDuration(value) === expected, `clamp ${value}`);
const boundaries = [[1, 1, 2], [2, 1, 3], [4, 3, 5], [5, 4, 10], [6, 5, 10], [9, 5, 10],
    [10, 5, 15], [25, 20, 30], [59, 55, 60], [60, 55, 75], [61, 60, 75], [74, 60, 75],
    [75, 60, 90], [299, 285, 300], [300, 285, 300]];
for (const [value, down, up] of boundaries)
    assert(stepDuration(value, false) === down && stepDuration(value, true) === up, `step boundary ${value}`);
for (let value = 1; value <= 300; value++) {
    assert(stepDuration(value, false) >= 1 && stepDuration(value, true) <= 300, `bounded steps ${value}`);
    assert((value === 1 || stepDuration(value, false) < value) &&
        (value === 300 || stepDuration(value, true) > value), `steps advance ${value}`);
}
let now = 1000 * MINUTE;
const model = new FocusModel(() => now);
assert(model.state === 'inactive' && !model.extend(), 'inactive cannot extend');
model.start(25);
const deadline = model.endTime;
now += 10 * MINUTE;
assert(model.remaining === 15 * MINUTE && model.elapsed === 10 * MINUTE && model.progress === 0.4, 'wall-clock progress');
model.extend();
assert(model.duration === 35 && model.endTime === deadline + 10 * MINUTE, 'active extension moves deadline');
now = model.endTime;
assert(model.update() === 'ending' && model.progress === 1 && model.remaining === 0, 'expiry enters ending');
now += 8 * SECOND;
model.extend();
assert(model.state === 'active' && model.remaining === 10 * MINUTE && model.duration === 45, 'ending extension gives ten fresh minutes');
for (const duration of [290, 295, 299, 300]) {
    model.start(duration);
    const extended = model.extend();
    assert(model.duration === 300 && extended === (duration < 300) && !model.extend(), `extension cap ${duration}`);
}
model.finish();
assert(model.state === 'inactive' && !model.endTime, 'Finish resets');
for (const [offset, expected] of [[MINUTE, 'active'], [0, 'ending'], [-SECOND, 'ending'],
    [-ENDING_TIME + 1, 'ending'], [-ENDING_TIME, 'inactive'], [-60 * MINUTE, 'inactive']])
    assert(model.resume(now + offset, 25) === expected, `resume offset ${offset}`);
assert(model.resume(0, 25) === 'inactive', 'zero deadline is inactive');
for (const [value, down, up] of [[1, 1, 2], [4, 3, 5], [5, 4, 10], [6, 5, 10],
    [15, 10, 20], [59, 55, 60], [60, 55, 60]])
    assert(stepBreak(value, false) === down && stepBreak(value, true) === up, `break step ${value}`);
assert(clampBreak(-20) === 1 && clampBreak(100) === 60, 'break clamp');
for (let value = 1; value <= 60; value++)
    assert(stepBreak(value, false) >= 1 && stepBreak(value, true) <= 60 &&
        (value === 1 || stepBreak(value, false) < value) &&
        (value === 60 || stepBreak(value, true) > value), `break steps bounded and advance ${value}`);
const cycle = {pomodoro: true, shortBreak: 5, longBreak: 15, rounds: 4};
for (const rounds of [1, cycle.rounds]) {
    const roundsAfterBreak = rounds === 1 ? [1] : [2, 3, 4, 1];
    for (const [i, next] of roundsAfterBreak.entries()) {
        const round = i + 1;
        assert(pomodoroNextText({...cycle, phase: 'focus', round, rounds}) ===
            (round === rounds ? 'Then a 15 min break' : 'Then a 5 min break'), `next break after round ${round} of ${rounds}`);
        for (const phase of ['short', 'long']) {
            assert(pomodoroNextText({...cycle, phase, round, rounds}) === `Then round ${next} of ${rounds}`,
                `next round after ${phase} break in round ${round} of ${rounds}`);
        }
    }
}
assert(pomodoroNextText({phase: 'focus', round: 2, rounds: 3, shortBreak: 8, longBreak: 20}) === 'Then a 8 min break',
    'next break follows the configured duration');

{
    const pomo = new FocusModel(() => now);
    pomo.start(25, cycle);
    const start = now;
    for (let round = 1; round <= 8; round++) {
        assert(pomo.state === 'active' && pomo.phase === 'focus' && pomo.round === (round - 1) % 4 + 1 &&
            pomo.duration === 25, `Pomodoro focus round ${round}`);
        now = pomo.endTime;
        assert(pomo.update() === 'active' && pomo.phase === (round % 4 ? 'short' : 'long') &&
            pomo.duration === (round % 4 ? 5 : 15) && pomo.progress === 0, `automatic break ${round}`);
        now = pomo.endTime;
        pomo.update();
    }
    assert(now - start === 260 * MINUTE && pomo.round === 1, 'two full cycles restart at round one');
    pomo.skip();
    assert(pomo.phase === 'short' && pomo.round === 1 && pomo.remaining === 5 * MINUTE, 'Skip jumps to a fresh break');
    pomo.extend();
    assert(pomo.duration === 15 && pomo.remaining === 15 * MINUTE && pomo.focusDuration === 25 &&
        pomo.shortBreak === 5, 'extension changes only the current break');
    const resumed = new FocusModel(() => now);
    resumed.resume(pomo.endTime, 25, {...cycle, phase: pomo.phase, round: pomo.round, phaseDuration: pomo.duration});
    assert(resumed.duration === 15 && resumed.progress === 0, 'extended phase total survives resume');
    pomo.skip();
    assert(pomo.phase === 'focus' && pomo.round === 2 && pomo.duration === 25, 'Skip break advances round');
    pomo.extend();
    assert(pomo.duration === 35 && pomo.focusDuration === 25, 'focus extension is limited to this round');
    pomo.skip(); pomo.skip();
    assert(pomo.duration === 25 && pomo.round === 3, 'next round returns to the configured focus duration');
    pomo.finish();
    assert(pomo.state === 'inactive' && !pomo.endTime && pomo.phase === 'focus' && pomo.round === 1 &&
        !pomo.skip() && !pomo.extend(), 'Stop ends the whole cycle');
    pomo.start(25, {...cycle, rounds: 1}); pomo.skip();
    assert(pomo.phase === 'long', 'one-round cycle always gets a long break');
    pomo.skip(); assert(pomo.round === 1 && pomo.phase === 'focus', 'one-round cycle wraps');
}
{
    const start = now, end = start + 25 * MINUTE;
    for (const [elapsed, phase, round, remaining] of [[0, 'focus', 1, 25], [25, 'short', 1, 5],
        [30, 'focus', 2, 25], [89, 'short', 3, 1], [115, 'long', 4, 15],
        [130, 'focus', 1, 25], [177, 'focus', 2, 8], [130 * 10000 + 127, 'long', 4, 3]]) {
        now = start + elapsed * MINUTE;
        const resumed = new FocusModel(() => now);
        resumed.resume(end, 25, cycle);
        assert(resumed.state === 'active' && resumed.phase === phase && resumed.round === round &&
            resumed.remaining === remaining * MINUTE && resumed.duration === (phase === 'focus' ? 25 : phase === 'long' ? 15 : 5),
        `resume catches every missed phase at ${elapsed} minutes`);
    }
    const resumed = new FocusModel(() => now);
    resumed.resume(now - 16 * MINUTE, 25, {...cycle, phase: 'long', round: 4});
    assert(resumed.phase === 'focus' && resumed.round === 1 && resumed.remaining === 9 * MINUTE,
        'resume starts from a persisted long break');
    assert(resumed.resume(0, 25, cycle) === 'inactive', 'Pomodoro with no deadline stays inactive');
}
for (const state of ['inactive', 'ending'])
    assert(timerSchedule(state, MINUTE, true) === null, `${state} has no countdown timer`);
for (const visible of [false, true]) {
    for (const remaining of [1, SECOND, MINUTE - 1, MINUTE])
        assert(same(timerSchedule('active', remaining, visible), {seconds: 1}),
            'the last minute ticks every second with or without a visible countdown');
}
assert(same(timerSchedule('active', 25 * MINUTE, false), {milliseconds: 60000}), 'closed countdown wakes next minute');
assert(same(timerSchedule('active', 24 * MINUTE + 35 * SECOND, false), {milliseconds: 35000}), 'partial minute boundary');
assert(same(timerSchedule('active', 25 * MINUTE, true), {seconds: 1}), 'visible countdown wakes every second');
assert(timerSchedule('active', 0, true) === null, 'deadline stops active source');
assert(durationText(90) === '1 hr, 30 min' && digitalTime(3870 * SECOND) === '1:04:30', 'hour formats');
assert(digitalTime(1475 * SECOND) === '24:35' && digitalTime(0) === '0:00', 'digital minute formats');
let strings = focusStrings('inactive', false, 25, 0);
assert(strings.subtitle === null && strings.icon === 'Show Focus settings' && strings.label === strings.icon, 'first-use text');
strings = focusStrings('inactive', true, 25, 0);
assert(strings.subtitle === '25 min' && strings.icon === 'Start Focus. Timer set to 25 minutes.' &&
    strings.label === 'Show Focus settings. Timer set to 25 minutes.', 'saved inactive strings');
strings = focusStrings('active', true, 25, 24 * MINUTE);
assert(strings.subtitle === '24 min left' && strings.icon === 'Finish Focus. 24 minutes left.' &&
    strings.label === 'Show Focus settings. Focus is on, 24 minutes left.' &&
    strings.chip === 'Focus is on, 24 minutes left', 'active accessible strings');
strings = focusStrings('active', true, 25, 18 * MINUTE, {...cycle, phase: 'focus', round: 2});
assert(strings.subtitle === 'Round 2 · 18 min left' && strings.icon === 'Finish Focus. Focus, round 2 of 4. 18 minutes left.' &&
    strings.label === 'Show Focus settings. Focus, round 2 of 4. 18 minutes left.' &&
    strings.chip === 'Focus, round 2 of 4, 18 minutes left', 'round sublabel and accessible names');
for (const phase of ['short', 'long']) {
    strings = focusStrings('active', true, 25, 4 * MINUTE, {...cycle, phase, round: 2});
    const name = phase === 'short' ? 'Short break' : 'Long break';
    assert(strings.subtitle === 'Break · 4 min left' && strings.icon === `Finish Focus. ${name}. 4 minutes left.` &&
        strings.label === `Show Focus settings. ${name}. 4 minutes left.` && strings.chip === `${name}, 4 minutes left`,
    `${phase} break sublabel and accessible names`);
}
assert(focusStrings('active', true, 90, 64 * MINUTE).subtitle === '1 hr, 4 min left' &&
    focusStrings('active', true, 25, 30 * SECOND).subtitle === '30 sec left', 'hour/second sublabels');
assert(focusAction(false, 'inactive') === 'settings' && focusAction(true, 'inactive') === 'start' &&
    focusAction(true, 'active') === 'finish', 'first-use icon action');
for (const mode of ['user', 'unlock-dialog', 'gdm']) {
    for (const pinned of [true, false]) {
        for (const state of ['inactive', 'active', 'ending'])
            assert(focusVisible(mode, pinned, state) === (mode === 'user' && (pinned || state !== 'inactive')), 'pin/session visibility');
    }
}
for (const id of ['gnome-power-panel.desktop', 'org.gnome.SettingsDaemon.Power.desktop', 'gsd-power.desktop', 'org.gnome.clocks.desktop'])
    assert(focusAllowsSource({app: {get_id: () => id}}), `DND source exception ${id}`);
assert(focusAllowsSource({_appId: 'org.gnome.clocks'}) && !focusAllowsSource({title: 'Power'}) &&
    !focusAllowsSource({_appId: 'org.example.Chat'}), 'exceptions use app identity, never translated titles');

class Signals {
    constructor() { this.signals = new Map(); }
    connect(name, callback) {
        assert(name !== 'map' && name !== 'unmap', 'GNOME 51 uses notify::mapped');
        const id = ++serial;
        this.signals.set(id, {name, callback});
        return id;
    }
    connectObject(...args) {
        const owner = args.pop();
        for (let i = 0; i < args.length; i += 2) {
            const id = this.connect(args[i], args[i + 1]);
            this.signals.get(id).owner = owner;
        }
    }
    emit(name, ...args) {
        const signals = [...this.signals.values()].filter(signal => signal.name === name);
        for (const signal of signals.filter(signal => !signal.after))
            signal.callback(this, ...args);
    }
}
let serial = 0;
class Settings extends Signals {
    constructor(values = {}) { super(); this.values = values; }
    get_boolean(key) { return this.values[key] ?? false; }
    set_boolean(key, value) { this.set(key, value); }
    set(key, value) {
        if (this.values[key] === value) return;
        this.values[key] = value;
        this.emit(`changed::${key}`);
    }
}
for (const alreadyDnd of [false, true]) {
    const settings = new Settings(), banners = new Settings({'show-banners': !alreadyDnd});
    const dnd = new FocusDnd(settings, banners);
    banners.connectObject('changed::show-banners', () => dnd.changed(), dnd);
    dnd.acquire(true);
    assert(!banners.get_boolean('show-banners') && settings.get_boolean('focus-dnd-owned') === !alreadyDnd, 'claim only a new DND');
    dnd.release();
    assert(banners.get_boolean('show-banners') === !alreadyDnd && !settings.get_boolean('focus-dnd-owned'), 'release only owned DND');
    banners.set_boolean('show-banners', true);
    dnd.acquire(false);
    assert(banners.get_boolean('show-banners'), 'DND choice off');
    dnd.acquire(true);
    banners.set_boolean('show-banners', true);
    assert(!settings.get_boolean('focus-dnd-owned'), 'user DND override yields ownership');
    dnd.release();
    assert(banners.get_boolean('show-banners'), 'override stays on Finish');
    dnd.acquire(true);
    assert(settings.get_boolean('focus-dnd-owned') && !banners.get_boolean('show-banners'), 'ending extension can reacquire');
}

print(`Focus: ${checks} checks PASS`);
