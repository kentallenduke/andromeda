// Display-free gesture traces for Spec 83 B1.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {URL} from 'node:url';

class EventEmitter {
    callbacks = new Map();

    connect(signal, callback) {
        this.callbacks.set(signal, callback);
    }

    emit(signal) {
        this.callbacks.get(signal)?.();
    }
}

const source = readFileSync(new URL('../lib/wiggleDetector.js', import.meta.url), 'utf8');
const WiggleDetector = new Function('EventEmitter',
    source.replace(/^import [^\n]+\n/mu, '').replace(/^export /mu, '') + '\nreturn WiggleDetector;')(EventEmitter);

{
    const featureSource = readFileSync(new URL('../features/magicPointer.js', import.meta.url), 'utf8');
    const pending = new Map();
    const samples = [];
    let now = 0, pointer = [0, 0], nextId = 0, enabled = true;
    const glib = {
        PRIORITY_DEFAULT: 0, SOURCE_REMOVE: false,
        timeout_add(_priority, delay, callback) {
            assert.equal(delay, 8);
            pending.set(++nextId, callback);
            return nextId;
        },
        source_remove: id => pending.delete(id),
        get_monotonic_time: () => now,
    };
    const methods = featureSource.slice(featureSource.indexOf('    _queueWiggleSample()'),
        featureSource.indexOf('    get active()')).replace(/^    }$/gm, '    },');
    const sampler = new Function('GLib', 'St', 'global', `return {${methods}};`)(glib,
        {ThemeContext: {get_for_stage: () => ({scale_factor: 2})}}, {get_pointer: () => pointer});
    Object.assign(sampler, {_enabled: true, _wiggleSampleId: 0, _touchpad: true, _wiggleEnabled: () => enabled,
        _detector: {feed: (...args) => samples.push(args), reset() {}}});
    for (let i = 0; i < 10; i++)
        sampler._queueWiggleSample();
    assert.equal(pending.size, 1, 'cursor invalidations share a single timer');
    pointer = [60, 90];
    now = 8000;
    const id = sampler._wiggleSampleId;
    assert.equal(pending.get(id)(), false, 'sampling leaves no repeating source');
    pending.delete(id);
    assert.deepEqual(samples, [[30, 45, 8, true]], 'the timer feeds the latest logical position, time and device');
    sampler._queueWiggleSample();
    sampler._resetWiggle();
    enabled = false;
    sampler._queueWiggleSample();
    assert.equal(pending.size, 0, 'an opt-out cancels the pending sample and blocks rearming');
}

function fixture(level, touchpad = false, options) {
    const detector = new WiggleDetector(level, options);
    let triggers = 0;
    const signals = [];
    detector.connect('reversal', () => signals.push(detector.chain));
    detector.connect('triggered', () => triggers++);
    return {
        detector, signals,
        get triggers() { return triggers; },
        feed(points, start = 0, device = touchpad) {
            for (const [x, y, t] of points)
                detector.feed(x, y, start + t, device);
        },
    };
}

function sample(duration, hz, position) {
    return Array.from({length: Math.floor(duration * hz / 1000) + 1}, (_, i) => {
        const t = i * 1000 / hz;
        return [...position(t / 1000), t];
    });
}

function zigzag(legs, length, ms) {
    // The last leg has no following sample to mark a turn at its tip.
    return Array.from({length: legs + 1}, (_, i) => [i % 2 * length, 0, i * ms]);
}

function sine(hz, peakToPeak, sampleHz, angle = 0, drift = 0) {
    return sample(2400, sampleHz, t => {
        const displacement = peakToPeak / 2 * Math.sin(2 * Math.PI * hz * t);
        return [displacement * Math.cos(angle) + drift * t, displacement * Math.sin(angle)];
    });
}

function circle(hz) {
    return sample(2400, 125, t => [60 * Math.cos(2 * Math.PI * hz * t), 60 * Math.sin(2 * Math.PI * hz * t)]);
}

const dwell = sample(3200, 100, t => {
    const part = t % 0.8;
    const travel = (elapsed, duration) => Math.max(0, Math.min(1, elapsed / duration));
    return [200 * (travel(part, 0.1) - travel(part - 0.4, 0.1)), 0];
});
const unequalStrokes = sample(6 * 430, 100, t => {
    const part = t % 0.43;
    return [120 * (part <= 0.08 ? part / 0.08 : (0.43 - part) / 0.35), 0];
});
const travellingSawtooth = sample(1000, 100, t => {
    const x = 800 * t, segment = x % 160;
    return [x, Math.min(segment, 160 - segment)];
});
const rows = [
    ['straight 50 × 40 px steps at 60 ms', Array.from({length: 51}, (_, i) => [40 * i, 0, 60 * i]), '0000'],
    ['1500 px flick in 250 ms', sample(250, 100, t => [6000 * t, 0]), '0000'],
    ['800 px flick and 20 px overshoot', [...sample(160, 100, t => [5000 * t, 0]), [820, 0, 170], [800, 0, 180]], '0000'],
    ['7 × 40 px at 60 ms', zigzag(7, 40, 60), '0011', '0111'],
    ['7 × 28 px at 60 ms', zigzag(7, 28, 60), '0001', '0011'],
    ['7 × 40 px at 260 ms', zigzag(7, 40, 260), '0000'],
    ...[125, 60].flatMap(sampleHz => [
        [`5 Hz sine, 120 px peak to peak at ${sampleHz} Hz`, sine(5, 120, sampleHz), '1111'],
        [`diagonal 5 Hz sine at ${sampleHz} Hz`, sine(5, 120, sampleHz, Math.PI / 4), '1111'],
        [`drifting diagonal 5 Hz sine at ${sampleHz} Hz`, sine(5, 120, sampleHz, Math.PI / 4, 150), '1111'],
    ]),
    ['3 Hz sine, 300 px peak to peak', sine(3, 300, 125), '0111'],
    ['1.5 Hz sine, 200 px peak to peak', sine(1.5, 200, 125), '0000'],
    ['5 Hz tremor, 14 px peak to peak', sine(5, 14, 125), '0000'],
    ['sawtooth travelling at ±45°', travellingSawtooth, '0000'],
    ['200 px strokes with 300 ms dwell', dwell, '0000'],
    ['fast out and slow back, six times', unequalStrokes, '0000'],
    ['four strokes', zigzag(4, 80, 60), '0001'],
    ['five strokes', zigzag(5, 80, 60), '0011'],
    ['120 px circle at 3.5 rev/s', circle(3.5), '1111'],
    ['120 px circle at 1 rev/s', circle(1), '0000'],
];

for (const [name, points, mouse, touchpad = mouse] of rows) {
    for (const [device, expected] of [[false, mouse], [true, touchpad]]) {
        const actual = Array.from({length: 4}, (_, level) => {
            const test = fixture(level, device);
            test.feed(points);
            return test.triggers > 0 ? 1 : 0;
        }).join('');
        assert.equal(actual, expected, `${name}, ${device ? 'touchpad' : 'mouse'} levels 0–3`);
    }
}

for (const [name, sample] of [
    ['NaN x', [NaN, 0, 240]],
    ['infinite y', [0, Infinity, 240]],
    ['infinite timestamp', [0, 0, Infinity]],
    ['backwards timestamp', [0, 0, 179]],
]) {
    const test = fixture(3);
    test.feed(zigzag(3, 80, 60));
    test.feed([sample]);
    assert.equal(test.triggers, 0, `${name} cannot complete a wiggle`);
    test.feed([[0, 0, 210]]);
    assert.equal(test.triggers, 1, `${name} leaves the detector ready for the next valid sample`);
}

for (const touchpad of [false, true]) {
    const points = zigzag(7, 40, 60);
    const test = fixture(2, touchpad);
    test.feed(points);
    assert.equal(test.triggers, 1, 'first wiggle triggers once');
    test.detector.reset();
    test.feed(points, 500);
    assert.equal(test.triggers, 1, 'reset preserves the 1000 ms cooldown');
    test.feed(points, 1300);
    assert.equal(test.triggers, 2, 'cooldown expires');

    test.detector.ignore(3000, true);
    test.feed(points, 4000);
    assert.equal(test.triggers, 2, 'button suppresses wiggles until release');
    test.detector.ignore(4500);
    test.feed(zigzag(20, 40, 20), 4500);
    assert.equal(test.triggers, 2, 'release suppresses wiggles for 400 ms');
    test.feed(points, 4940);
    assert.equal(test.triggers, 3, 'release guard expires');

    test.detector.reset();
    const wake = 4940 + 420 + 31000;
    test.feed(points, wake);
    assert.equal(test.triggers, 3, 'first 420 ms suppressed after 31 seconds idle, including across reset');
    test.feed(points, wake + 480);
    assert.equal(test.triggers, 4, 'continued motion triggers after wake guard expires');

    const switched = fixture(2, touchpad);
    switched.feed(zigzag(4, 80, 60));
    switched.feed(zigzag(4, 80, 60), 300, !touchpad);
    assert.equal(switched.triggers, 0, 'changing device clears the reversal chain');
}

for (const touchpad of [false, true]) {
    const test = fixture(2, touchpad, {cooldownMs: 0});
    const events = [];
    test.detector.connect('reversal', () => events.push(test.detector.chain));
    test.detector.connect('triggered', () => events.push('triggered'));
    test.feed(zigzag(9, 80, 60));
    assert.deepEqual(events, [2, 3, 4, 'triggered', 5, 6, 7, 8],
        'reversals include the trigger stroke and four uninterrupted growth strokes');
    test.feed(zigzag(5, 80, 60), 760);
    assert.deepEqual(events.slice(-4), [2, 3, 4, 'triggered'], 'a new shake can trigger without cooldown');

    const cooldown = fixture(2, touchpad, {cooldownMs: 100});
    cooldown.feed(zigzag(5, 80, 60));
    assert.deepEqual(cooldown.signals, [2, 3, 4]);
    cooldown.feed(zigzag(9, 80, 10), 302);
    assert.equal(cooldown.triggers, 1);
    assert.deepEqual(cooldown.signals, [2, 3, 4], 'cooldown suppresses reversals too');
    cooldown.feed(zigzag(5, 80, 60), 410);
    assert.equal(cooldown.triggers, 2);
}
console.log(`Wiggle detector: ${rows.length} gesture traces at all levels on both device kinds, plus stateful checks PASS`);
