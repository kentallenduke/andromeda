import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {blow, clockHour, fallbackScenes, mapDetail, pal, skyForIcon, sunOver, windForSpeed, WX}
    from '../lib/screenSaver/sceneData.js';
import {nextMinuteDelay, Pacer, renderSize, sceneRate} from '../lib/screenSaver/pacer.js';
import {overlayInk} from '../lib/screenSaver/photoMotion.js';
import {FILM_PLANES, FILM_SLOTS, FilmReader, filmSlot, FRAME_BYTES, nextSlot, packPlanes, RING_BYTES}
    from '../lib/screenSaver/film.js';

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

function equal(actual, expected, message) {
    assert(JSON.stringify(actual) === JSON.stringify(expected), `${message}: ${JSON.stringify(actual)}`);
}

function close(actual, expected, message) {
    assert(Math.abs(actual - expected) < 1e-8, `${message}: ${actual}`);
}

equal([NaN, -1, 0, 5.99, 6, 17.99, 18, 50].map(windForSpeed),
    ['Breezy', 'Breezy', 'Calm', 'Calm', 'Breezy', 'Breezy', 'Windy', 'Windy'], 'wind bands');
const wind = [0, 0, 0, 0];
assert(blow(40, 'Breezy', wind) === wind, 'reuse the wind vector');
equal(wind, [.5, .10, 0, 0], 'calm before the first gust');
blow(51, 'Breezy', wind);
assert(wind[2] > wind[3], 'a gust reaches the left edge first');
assert(blow(57, 'Breezy')[2] < wind[2], 'a gust decays');
equal(['weather-clear-night', 'weather-few-clouds', 'weather-overcast', 'weather-drizzle', 'weather-showers', 'weather-showers-heavy', 'weather-storm',
    'weather-snow', 'weather-fog', undefined].map(skyForIcon),
['Clear', 'Partly cloudy', 'Cloudy', 'Drizzle', 'Rain', 'Heavy rain', 'Heavy rain', 'Snow', 'Fog', 'Partly cloudy'], 'weather icons');
equal(WX.Drizzle, [.90, .3, 0, 0], 'drizzle uniforms');
equal(WX.Rain, [.93, 1, 0, 0], 'rain uniforms');
equal(WX['Heavy rain'], [1, 2, 0, 0], 'heavy rain uniforms');
equal(WX.Fog, [.45, 0, 0, 1], 'fog uniforms');

const night = pal(22);
equal(pal(3), night, 'night holds at 3 AM');
equal(pal(5.99), night, 'night holds until dawn');
equal(pal(6.02), pal(10.99), 'morning holds');
equal(pal(11.02), pal(16.99), 'day holds');
equal(pal(17.02), pal(20.99), 'evening holds');
equal(pal(24), pal(0), 'palette wraps at midnight');
for (const [hour, colors, look] of [
    [7, [143, 216, 255, 255, 176, 112], [.22, .95, .22]],
    [12, [127, 233, 255, 255, 138, 216], [.20, .95, .22]],
    [18, [58, 138, 216, 224, 106, 64], [.24, .8, .16]],
    [22, [47, 184, 224, 192, 74, 176], [.22, .8, .16]],
]) {
    const {f, v} = pal(hour);
    equal(f, colors.map(channel => (channel / 255) ** 2.2), `linear fin colors at ${hour}:00`);
    equal(v, look, `fin strength, rim and sheen at ${hour}:00`);
}
for (const hour of [6, 11, 17, 21]) {
    const before = pal(hour - .01);
    const after = pal(hour + .02);
    const halfway = pal(hour + 1 / 120);
    equal(pal(hour), before, `fade starts at ${hour}:00`);
    equal(pal(hour + 1 / 60), after, `fade ends after one minute at ${hour}:00`);
    for (const key of ['c', 'g', 'w', 'f', 'v']) {
        for (let i = 0; i < halfway[key].length; i++)
            close(halfway[key][i], (before[key][i] + after[key][i]) / 2, `halfway at ${hour}:00, ${key}[${i}]`);
    }
}
const palette = pal(12);
const {c, g, w, f, v} = palette;
equal([c.length, g.length, w.length, f.length, v.length], [24, 4, 4, 6, 3], 'palette uniform sizes');
assert(pal(22, palette) === palette, 'reuse the palette object');
assert(palette.c === c && palette.g === g && palette.w === w && palette.f === f && palette.v === v,
    'reuse the palette arrays');
equal(palette, night, 'refill the palette arrays');

const now = new Date(2026, 5, 21, 12, 30, 36, 0);
close(clockHour(now), 12.51, 'clock hour includes seconds');
const sun = sunOver(12 - now.getTimezoneOffset() / 60, now);
assert(sun[0] > .4 && sun[0] < .42 && Math.abs(sun[1]) < .02, 'June solstice near UTC noon');
const earth = [1, 2, 0, 0];
assert(sunOver(12 - now.getTimezoneOffset() / 60, now, earth, 2) === earth, 'reuse the Earth vector');
equal(earth, [1, 2, ...sun], 'sun position preserves the home coordinates');
close(mapDetail('mountains', 720), 1, 'mountain map mip level');
close(mapDetail('earth', 4096 / (4 * Math.PI * .425)), 1, 'Earth map mip level');

equal(fallbackScenes('tea'), ['tea', 'prism', 'overlap'], 'fallback order');
equal(fallbackScenes('prism'), ['prism', 'overlap'], 'Prism once');
equal(fallbackScenes('overlap'), ['overlap', 'prism'], 'Overlap once');
equal([5.99, 6, 18.59, 18.6].map(hour => overlayInk('clothesline', hour)),
    ['normal', 'clothesline-day', 'clothesline-day', 'normal'], 'Clothesline overlay follows daytime');
equal([6.49, 6.5, 17.49, 17.5].map(hour => overlayInk('overlap', hour)),
    ['normal', 'overlap-day', 'overlap-day', 'normal'], 'Overlap overlay follows its own daytime');
equal([0, 12].map(hour => overlayInk('drift', hour)), ['drift', 'drift'], 'Drift keeps its violet halo');
equal(overlayInk('sky', 12), 'normal', 'other scenes keep white ink');

equal(renderSize(1600, 1000), [1600, 1000], 'native size below the cap');
equal(renderSize(1600, 1000, .5), [800, 500], 'adaptive size factor');
const [width, height] = renderSize(2560, 1600);
assert(width * height <= 2300000 && width * height > 2290000, 'physical size cap');
equal([sceneRate('dunes', 30, true), sceneRate('seashore', 25, true), sceneRate('prism', 30, true),
    sceneRate('dunes', 30, false)], [15, 25, 30, 30], 'animated rates on battery and AC');
equal([125000, 179999, 180000, 180010].map(nextMinuteDelay), [55010, 11, 60010, 60000],
    'still frames tick just after the next wall-clock minute');

let milliseconds = 0;
const pacer = new Pacer(() => milliseconds);
assert(pacer.tick(), 'first tick draws');
assert(!pacer.tick(), 'skip until painted');
pacer.painted();
assert(pacer.tick(), 'a paint releases the next tick');
pacer.reset();

for (let i = 0; i < 4; i++) {
    pacer.painted();
    pacer.tick();
}
pacer.tick();
milliseconds += 3000;
assert(!pacer.adapt(), 'exactly 20 percent skipped keeps the size');
for (const [size, rate] of [[.75, 1], [.5, 1], [.5, .5]]) {
    pacer.painted();
    pacer.tick();
    pacer.tick();
    milliseconds += 2999;
    assert(!pacer.adapt(), 'wait for the full sample window');
    milliseconds++;
    assert(pacer.adapt(), 'too many skips reduces work');
    equal([pacer.sizeStep, pacer.rateFactor], [size, rate], 'adaptive size and rate sequence');
}
pacer.reset();
milliseconds += 3000;
assert(!pacer.adapt() && pacer.rateFactor === .5, 'a quiet window never raises the rate');

equal(FILM_PLANES.map(({size, offset}) => [size, offset]),
    [[2304000, 0], [576000, 2304000], [576000, 2880000]], 'packed I420 planes');
equal(RING_BYTES, FRAME_BYTES * FILM_SLOTS, 'ring sizing');
equal([nextSlot(0), nextSlot(1), nextSlot(2)], [1, 2, 0], 'slot rotation');
equal(['0', '1', '2', '3', '01', ' 0', null].map(filmSlot), [0, 1, 2, -1, -1, -1, -1], 'strict replies');
const rows = new Uint8Array([99, 1, 2, 99, 3, 4, 99, 5, 6]);
const packed = new Uint8Array(6);
const planes = [{width: 2, height: 2, offset: 0, size: 4}, {width: 2, height: 1, offset: 4, size: 2}];
packPlanes(rows, [1, 7], [3, 2], packed, planes);
equal([...packed], [1, 2, 3, 4, 5, 6], 'drop decoder row padding');
try {
    packPlanes(rows, [1, 8], [3, 2], packed, planes);
    throw new Error('Malformed plane accepted');
} catch (error) {
    equal(error.message, 'Invalid film plane', 'reject truncated planes');
}

async function checkFilm(path, loopAfter) {
    const temporary = GLib.dir_make_tmp('andromeda-saver-test-XXXXXX');
    const oldRuntime = GLib.getenv('XDG_RUNTIME_DIR');
    GLib.setenv('XDG_RUNTIME_DIR', temporary, true);
    const helper = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent()
        .get_child('screen-saver-film.js').get_path();
    const reader = new FilmReader(helper, path);
    const wait = () => new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, 5, () => {
        resolve();
        return GLib.SOURCE_REMOVE;
    }));
    try {
        reader.start();
        const deadline = GLib.get_monotonic_time() + 20 * GLib.USEC_PER_SEC;
        const frames = loopAfter ? loopAfter + 1 : 6;
        let first;
        for (let i = 0; i < frames; i++) {
            let frame = reader.takeFrame();
            while (!frame && GLib.get_monotonic_time() < deadline) {
                await wait();
                frame = reader.takeFrame();
            }
            assert(frame, `helper did not deliver frame ${i}`);
            equal(frame.map(plane => plane.length), FILM_PLANES.map(plane => plane.size), 'live I420 planes');
            const hash = GLib.compute_checksum_for_data(GLib.ChecksumType.MD5, frame[0]);
            first ??= hash;
            if (i === loopAfter)
                equal(hash, first, 'the film loops back to the first frame');
        }
    } finally {
        await reader.stop();
        const dir = GLib.build_filenamev([temporary, 'andromeda']);
        GLib.rmdir(dir);
        GLib.rmdir(temporary);
        if (oldRuntime)
            GLib.setenv('XDG_RUNTIME_DIR', oldRuntime, true);
        else
            GLib.unsetenv('XDG_RUNTIME_DIR');
    }
}

if (ARGV[0])
    await checkFilm(ARGV[0], Number(ARGV[1]));
print('screen saver scenes tests passed');
