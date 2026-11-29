// Display-free samples and real cairo rasterization of the shipped AOSP art.
// gjs -m tools/lottie-test.js
import './motion-test-utils.js';
import Cairo from 'cairo';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {LottieAnimation, animationFile, loadAnimation, sampleProperty, trimPath} from '../lib/lottie.js';
import {pngPixels} from './probe/probe-ext/lottiePixels.js';

const motionTime = globalThis.motionTime;
let checks = 0;
function assert(value, message) {
    if (!value)
        throw new Error(message);
    checks++;
}
const near = (actual, expected, message, tolerance = 0.0001) =>
    assert(Math.abs(actual - expected) < tolerance, `${message}: ${actual} != ${expected}`);
const names = ['fingerprint_to_error', 'error_to_fingerprint', 'fingerprint_to_unlock'];
const animations = Object.fromEntries(names.map(name => [name,
    new LottieAnimation(new TextDecoder().decode(animationFile(name).load_contents(null)[1]))]));
const error = animations.fingerprint_to_error;
const back = animations.error_to_fingerprint;
const unlock = animations.fingerprint_to_unlock;
const item = (layer, type) => layer.shapes.find(shape => shape.ty === type);
const group = (layer, index, type) => layer.shapes.filter(shape => shape.ty === 'gr')[index].it.find(s => s.ty === type);
const colours = {primary: {fl: '#00000000', st: '#ffffff'}, onPrimary: '#ffffff', red200: '#ff0000'};

for (const [i, name] of names.entries()) {
    const animation = animations[name];
    assert(!animation._data, `${name}: parsing is lazy`);
    assert(animation.data.w === 80 && animation.data.h === 80 && animation.data.fr === 60, `${name}: canvas/framerate`);
    near(animation.duration, [350, 25 * 1000 / 60, 31 * 1000 / 60][i], `${name}: duration`);
    const first = animation.sample(0);
    const fingerprint = first.find(layer => layer.cl === 'onPrimary' && layer.shapes.length > 1);
    near(group(fingerprint, 0, 'sh').path.v[0][0], -9.818, `${name}: first fingerprint vertex`);
    near(group(fingerprint, 0, 'sh').path.o[0][0], 1.455, `${name}: outgoing tangent`);
    near(group(fingerprint, 0, 'st').c[0], 0.82745098, `${name}: source color`);
    assert(JSON.stringify(animation.sample(-100)) === JSON.stringify(first), `${name}: clamp before ip`);
    assert(JSON.stringify(animation.sample(1000)) === JSON.stringify(animation.sample(animation.data.op)),
        `${name}: clamp after op`);
}
near(item(error.sample(0)[0], 'tm').s, 0, 'error initial trim');
near(item(error.sample(5)[0], 'tm').s, 87.783360481, 'error eased trim');
near(item(error.sample(10)[0], 'tm').s, 100, 'error fingerprint is fully trimmed');
near(group(error.sample(13)[1], 0, 'tr').s[1], 92.931210091, 'error per-dimension easing');
near(group(error.sample(16)[1], 0, 'tr').s[1], 110, 'error overshoot keyframe');
near(group(error.sample(21)[1], 0, 'tr').s[1], 100, 'error settled exclamation scale');
near(item(back.sample(0)[0], 'tm').e, 0, 'back starts without fingerprint');
near(item(back.sample(12.5)[0], 'tm').e, 64.463402219, 'back eased trim');
near(item(back.sample(25)[0], 'tm').e, 100, 'back final trim');
near(group(back.sample(7)[1], 0, 'tr').s[1], 89.725246113, 'back easing with overshoot handles');
assert(back.sample(25).filter(layer => layer.cl === 'red200').length === 1 &&
    group(back.sample(25)[1], 0, 'tr').s[1] === 0, 'back excludes expired ring and collapses the exclamation');
const morph = unlock.sample(7.5)[1];
near(group(morph, 1, 'sh').path.v[0][0], -11.691912036, 'unlock interpolated path x');
near(group(morph, 1, 'sh').path.v[0][1], 11.320530294, 'unlock interpolated path y');
near(group(unlock.sample(31)[1], 0, 'sh').path.v[0][0], 18.568, 'unlock final open shackle');
near(group(unlock.sample(31)[1], 2, 'st').o, 0, 'unlock hides inner fingerprint');

const hold = {a: 1, k: [{t: 0, s: [2], h: 1}, {t: 10, s: [8]}, {t: 20, s: [10]}]};
near(sampleProperty(hold, 9), 2, 'hold keyframe');
near(sampleProperty(hold, 10), 8, 'hold boundary');
near(sampleProperty({a: 1, k: [{t: 0, s: [0], e: [10]}, {t: 10}]}, 10), 10, 'legacy terminal keyframe');
const line = {v: [[0, 0], [100, 0]], i: [[0, 0], [0, 0]], o: [[0, 0], [0, 0]], c: false};
let cut = trimPath(line, {s: 25, e: 75, o: 0});
near(cut[0][0][0], 25, 'length trim start');
near(cut[0].at(-1)[0], 75, 'length trim end');
cut = trimPath(line, {s: 0, e: 50, o: 270});
assert(cut.length === 2, 'offset wraps across the path end');
near(cut[0][0][0], 75, 'wrapped trim start');
near(cut[1].at(-1)[0], 25, 'wrapped trim end');
assert(!trimPath(line, {s: 10, e: 10, o: 0}).length, 'zero trim paints nothing');
const curve = {v: [[0, 0], [20, 0]], i: [[0, 0], [0, 20]], o: [[0, 20], [0, 0]], c: false};
cut = trimPath(curve, {s: 0, e: 50, o: 0});
near(cut[0].at(-1)[0], 10, 'cubic is flattened and cut by length', 0.01);
near(cut[0].at(-1)[1], 15, 'cubic cut follows the curve rather than the vertex chord', 0.01);

// GJS cairo.ImageSurface has no getData(). PNG is only a test transport to inspect
// the pixels, decoded with Gio's zlib converter (no image loaders/session bus).
const directory = GLib.dir_make_tmp('andromeda-lottie-XXXXXX');
let serial = 0;
function raster(animation, frame, map = colours, size = 80) {
    const surface = new Cairo.ImageSurface(Cairo.Format.ARGB32, size, size);
    const cr = new Cairo.Context(surface);
    animation.draw(cr, frame, size, size, map);
    const path = `${directory}/${++serial}.png`;
    surface.writeToPNG(path);
    cr.$dispose();
    const pixels = pngPixels(GLib.file_get_contents(path)[1]);
    GLib.unlink(path);
    return pixels;
}
try {
    for (const name of names) {
        const a = animations[name];
        for (const frame of [0, a.data.op / 2, a.data.op])
            assert(raster(a, frame).count > 20, `${name}: frame ${frame} paints non-empty pixels`);
        assert(raster(a, a.data.op / 2, colours, 56).count > 10, `${name}: actual 56px canvas paints`);
    }
    const end = raster(error, error.data.op);
    assert(end.red > 300, 'error end paints red ring and exclamation');
    for (const y of [26, 28, 33, 38, 42, 49, 50])
        assert(end.pixel(40, y)[0] > 200 && end.pixel(40, y)[3] > 200, `error center column red at y=${y}`);
    assert(end.pixel(40, 46)[3] === 0 && end.pixel(40, 54)[3] === 0,
        'exclamation has the gap above its dot and clear space below');
    assert(raster(error, 0).red === 0 && raster(back, 25).red === 0, 'idle and recovered glyph have no error pixels');
    const light = raster(error, 0, {...colours, onPrimary: '#1f1f1f'});
    assert(light.count > 100 && light.pixel(40, 22)[0] === 31 && light.pixel(40, 22)[3] > 200,
        'caller light ink replaces source color');
    assert(raster(unlock, 31).red === 0 && raster(unlock, 31).count > 100, 'unlock end paints ink, no red');

    const property = k => ({a: 0, k});
    const rect = {v: [[0, 0], [10, 0], [10, 6], [0, 6]],
        i: Array.from({length: 4}, () => [0, 0]), o: Array.from({length: 4}, () => [0, 0]), c: true};
    const fixture = new LottieAnimation({w: 80, h: 80, fr: 60, ip: 0, op: 20, layers: [{
        ty: 4, cl: 'test', ip: 0, op: 20,
        ks: {p: property([40, 40]), a: property([5, 3]), r: property(90), s: property([200, 200]), o: property(50)},
        shapes: [{ty: 'gr', it: [{ty: 'gr', it: [
            {ty: 'sh', ks: property(rect)},
            {ty: 'fl', c: property([0, 0, 1, 1]), o: property(100)},
            {ty: 'tr', p: {a: 1, k: [{t: 0, s: [0, 0]}, {t: 10, s: [10, 0]}]}, o: property(50)},
        ]}, {ty: 'tr', p: property([0, 5])}]}],
    }]});
    const transformed = raster(fixture, 10, {test: '#00ff00'});
    assert(transformed.pixel(30, 60)[1] === 255 && Math.abs(transformed.pixel(30, 60)[3] - 64) <= 1,
        'layer anchor/rotation/scale/opacity and nested animated group position/opacity compose');
    assert(transformed.pixel(40, 40)[3] === 0, 'transformed fill leaves the original position empty');
    // Two draws deliberately produce a single unsupported-feature warning.
    fixture.data.layers[0].shapes.push({ty: 'unknown-test-shape'});
    assert(raster(fixture, 10, {test: '#00ff00'}).count > 20 &&
        raster(fixture, 10, {test: '#00ff00'}).count > 20, 'unknown shapes retain supported drawing');
} finally {
    GLib.rmdir(directory);
}

const loop = new GLib.MainLoop(null, false);
const file = animationFile('fingerprint_to_error');
const firstRead = loadAnimation(file);
assert(loadAnimation(file) === firstRead, 'async asset reads are shared');
let loaded, loadError;
firstRead.then(a => { loaded = a; loop.quit(); }).catch(e => { loadError = e; loop.quit(); });
loop.run();
if (loadError)
    throw loadError;
assert(loaded instanceof LottieAnimation && !loaded._data, 'async read defers parsing until use');
near(loaded.duration, 350, 'async asset content');

// Exercise the real actor adapter without a display, with an explicit frame clock.
const actorFile = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().resolve_relative_path('lib/lottieActor.js');
const actorSource = new TextDecoder().decode(actorFile.load_contents(null)[1]);
const settings = {enable_animations: true, reducedMotion: 0, slow_down_factor: 1, connectObject() {}};
const clocks = [];
class Timeline {
    constructor(props) { Object.assign(this, props); clocks.push(this); }
    connectObject(_frame, step, _completed, complete) { this.step = step; this.complete = complete; }
    disconnectObject() { this.disconnected = true; }
    start() { this.running = true; }
    stop() { this.running = false; }
}
class Area {
    constructor() { this._init(); }
    _init(props) { Object.assign(this, props); this.mapped = true; }
    connect() {}
    queue_repaint() { this.paints = (this.paints ?? 0) + 1; }
}
const LottieActor = new Function('Clutter', 'GObject', 'St', 'stable', 'motionTime', 'adjustAnimationTime',
    actorSource.replace(/^import .*;\n/gm, '').replace('export const', 'const') + '\nreturn LottieActor;')(
    {Timeline, ActorAlign: {CENTER: 1}}, {registerClass: c => c},
    {DrawingArea: Area, Settings: {get: () => settings}, ReducedMotion: {REDUCE: 1}}, a => a, motionTime,
    ms => ms * settings.slow_down_factor);
const actor = new LottieActor();
let completed = 0;
for (const name of names) {
    const a = animations[name];
    actor.play(a, () => completed++);
    const clock = clocks.at(-1);
    near(clock.duration, motionTime(a.duration), `${name}: motion duration`, 0.001);
    clock.step(clock, clock.duration / 2);
    near(actor.frame, a.data.op / 2, `${name}: elapsed samples source framerate at motion scale`);
    clock.complete();
    near(actor.frame, a.data.op, `${name}: completion holds end frame`);
    assert(!clock.running && clock.disconnected, `${name}: clock stopped and disconnected`);
}
assert(completed === 3, 'each animation completes once');
actor.play(unlock, () => completed++, 600);
assert(clocks.at(-1).duration === 517, 'success clock uses its 517 ms source duration at default speed');
settings.reducedMotion = 1;
actor._motionChanged();
assert(completed === 4 && !actor._timeline && actor.frame === 31, 'reduced motion during play jumps to end and releases completion');
settings.reducedMotion = 0;
settings.enable_animations = false;
actor.play(error, () => completed++);
assert(completed === 5 && actor.frame === 21 && !actor._timeline, 'animations off completes inline at end frame');
settings.enable_animations = true;
actor.play(back, () => completed++);
actor.stop();
assert(completed === 5 && !actor._timeline && !clocks.at(-1).running, 'stop cancels clock and callback');
actor.mapped = false;
actor.play(unlock, () => completed++);
assert(completed === 6 && !actor._timeline, 'unmapped actor never starts a clock without a stage');
actor.mapped = true;
for (const factor of [0.25, 0.5, 1, 2]) {
    settings.slow_down_factor = factor;
    for (const name of names) {
        const animation = animations[name];
        actor.play(animation);
        const clock = clocks.at(-1);
        near(clock.duration, motionTime(animation.duration) * factor, `${name}/${factor}: duration scales once`);
        clock.step(clock, clock.duration / 2);
        near(actor.frame, animation.data.op / 2, `${name}/${factor}: source frame at midpoint`);
        clock.complete();
    }
    actor.play(unlock, null, 600);
    near(clocks.at(-1).duration, Math.min(motionTime(unlock.duration) * factor, 600),
        `success/${factor}: cap applies after animation speed`);
    actor.stop();
}
print(`Lottie: ${checks} checks PASS`);
