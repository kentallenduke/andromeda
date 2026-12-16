// Display-free checks for spec 101's approved B2, V1, H5, M4 and K1 motion.
import Cairo from 'cairo';
import GLib from 'gi://GLib';
import Rsvg from 'gi://Rsvg?version=2.0';

import {HeadphoneMotion, KeyboardMotion, MicMotion, SunMotion, VolumeMotion,
    isHeadphoneIcon, microphoneState, volumeState} from '../lib/sliderIconMotion.js';
import {pngPixels} from './probe/probe-ext/lottiePixels.js';

const SIZE = 24;
const STATUS = '/usr/share/icons/Adwaita/symbolic/status';
const DEVICES = '/usr/share/icons/Adwaita/symbolic/devices';
const STATES = ['muted', 'low', 'medium', 'high'];
const VOLUME_STATES = [...STATES, 'overamplified'];
const directory = GLib.dir_make_tmp('andromeda-slider-motion-XXXXXX');
const sample = `${directory}/icon.png`;

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

function raster(draw) {
    const surface = new Cairo.ImageSurface(Cairo.Format.ARGB32, SIZE, SIZE);
    const cr = new Cairo.Context(surface);
    try {
        cr.setSourceRGB(1, 1, 1);
        draw(cr);
        surface.writeToPNG(sample);
        return pngPixels(GLib.file_get_contents(sample)[1]);
    } finally {
        cr.$dispose();
        GLib.unlink(sample);
    }
}

function frame(motion, rtl = false) {
    return raster(cr => motion.draw(cr, {size: SIZE, rtl}));
}

function renderSvg(cr, svg, name) {
    assert(svg.render_document(cr, new Rsvg.Rectangle({x: 0, y: 0, width: SIZE, height: SIZE})),
        `${name} renders through librsvg`);
}

function compare(actual, expected, message, {mean = 0, peak = 0, mirror = false} = {}) {
    let total = 0, max = 0;
    for (let y = 0; y < SIZE; y++) {
        for (let x = 0; x < SIZE; x++) {
            const delta = Math.abs(actual.pixel(x, y)[3] - expected.pixel(mirror ? SIZE - x - 1 : x, y)[3]);
            total += delta;
            max = Math.max(max, delta);
        }
    }
    const error = total / SIZE ** 2;
    assert(error <= mean && max <= peak, `${message} (mean ${error.toFixed(3)}, peak ${max})`);
}

function checkVolume() {
    const volume = new VolumeMotion();
    const rests = VOLUME_STATES.map((name, state) => {
        const iconName = `audio-volume-${name}-symbolic`;
        assert(volumeState(iconName) === state, `${iconName} maps to state ${state}`);
        volume.snap(state);
        const drawn = frame(volume);
        const svg = Rsvg.Handle.new_from_file(`${STATUS}/${iconName}.svg`);
        const stock = raster(cr => renderSvg(cr, svg, iconName));
        // Compare alpha so the symbolic theme's foreground color is immaterial.
        // The stroked mute X and the SVG's filled round caps can antialias differently.
        compare(drawn, stock, `${name} rest matches Adwaita`, {mean: 0.5, peak: 20});
        compare(frame(volume, true), drawn, `${name} mirrors in RTL`, {mean: 0.5, peak: 20, mirror: true});
        return drawn;
    });
    for (const name of ['audio-input-microphone-symbolic', null])
        assert(volumeState(name) === -1 && !isHeadphoneIcon(name), `${name} passes through`);

    for (let from = 0; from < rests.length; from++) {
        for (let to = 0; to < rests.length; to++) {
            if (from === to)
                continue;
            const label = `${VOLUME_STATES[from]} to ${VOLUME_STATES[to]}`;
            volume.snap(from);
            volume.setTarget(to);
            assert(volume.advance(0), `${label} starts a tween`);
            compare(frame(volume), rests[from], `${label} starts at its rest frame`);
            assert(!volume.advance(240), `${label} finishes by 240 ms`);
            compare(frame(volume), rests[to], `${label} ends at its rest frame`);

            volume.snap(from);
            volume.setTarget(to);
            assert(volume.advance(91), `${label} is still in flight`);
            const before = frame(volume);
            volume.setTarget(from);
            volume.advance(0);
            compare(frame(volume), before, `${label} retargets continuously`);
            assert(!volume.advance(240), `${label} returns to its starting state`);
            compare(frame(volume), rests[from], `${label} retarget ends at rest`);
        }
    }

    volume.snap(0);
    volume.setTarget(3, ms => 2 * ms);
    assert(volume.advance(240) && !volume.advance(240), 'volume honors adjusted durations');
    print('PASS: Adwaita volume rests, both directions, all transitions and mid-tween retargets');
}

function slashedSvg(svg, name, fraction) {
    return raster(cr => {
        renderSvg(cr, svg, name);
        cr.scale(SIZE / 16, SIZE / 16);
        cr.setLineCap(Cairo.LineCap.ROUND);
        cr.moveTo(1.5, 1.5);
        cr.lineTo(1.5 + 13 * fraction, 1.5 + 13 * fraction);
        cr.setOperator(Cairo.Operator.DEST_OUT);
        cr.setLineWidth(4.2);
        cr.strokePreserve();
        cr.setOperator(Cairo.Operator.OVER);
        cr.setLineWidth(2);
        cr.stroke();
    });
}

function checkHeadphoneSpring() {
    const motion = new HeadphoneMotion('audio-headphones-symbolic');
    const start = {level: 0.3, muted: false};
    for (const direction of [1, -1]) {
        motion.snap(start);
        motion.setTarget({...start, level: start.level + direction * 0.054});
        assert(!motion.advance(0), `no thump below the step threshold in direction ${direction}`);
        motion.setTarget({...start, level: start.level + direction * 0.055});
        assert(motion.advance(0), `thump fires at ${direction * 0.055}`);
        assert(motion._flex.x === 0 && motion._flex.vel > 0, 'a thump adds velocity without jumping');
    }
    for (const direction of [1, -1]) {
        motion.snap(start);
        motion.setTarget({level: start.level + direction * 0.2, muted: true});
        assert(motion._flex.x === 0 && motion._flex.vel === 0, `no thump while muted in direction ${direction}`);
    }
    motion.snap(start);
    motion.setTarget({...start, level: 0.004});
    assert(motion.advance(16) && motion._flex.x === 0, 'near-silent level draws only the slash');
    motion.setTarget({...start, level: 0.059});
    assert(motion._flex.vel > 0, 'near-silent level resets the step baseline');

    for (const level of [0.1, 0.5, 1]) {
        motion.snap({...start, level: level - 0.06});
        motion.setTarget({...start, level});
        let peak = 0, low = 0;
        for (let ms = 0; ms < 1500 && motion.advance(4); ms += 4) {
            peak = Math.max(peak, motion._flex.x);
            low = Math.min(low, motion._flex.x);
        }
        const strength = 0.015 + 0.2 * level ** 2;
        assert(Math.abs(peak - strength) <= 0.05 * strength, `peak ${peak} is within 5% of ${strength} at ${level}`);
        if (level === 0.1)
            assert(low >= -0.005, 'quiet thump has no visible rebound');
        if (level === 1)
            assert(low < -0.005, 'loud thump rebounds');
    }

    const loud = {...start, level: 1};
    const beforeLoud = {...start, level: 0.94};
    motion.snap(beforeLoud);
    motion.setTarget(loud);
    motion.advance(30);
    const normalFlex = motion._flex.x;
    motion.snap(beforeLoud);
    motion.setTarget(loud, ms => 2 * ms);
    motion.advance(60);
    assert(Math.abs(motion._flex.x - normalFlex) < 0.05 * normalFlex, 'spring honors adjusted time');
    motion.setTarget(beforeLoud, () => 0);
    assert(!motion.advance(0) && motion._flex.x === 0, 'zero animation time snaps an active spring');

    let peak = 0;
    for (let i = 0; i < 10; i++) {
        // Rebase silently between hits so every impulse is fired at full volume.
        motion.setTarget({...beforeLoud, muted: true});
        motion.setTarget(loud);
        for (let ms = 0; ms < 30; ms++) {
            motion.advance(1);
            peak = Math.max(peak, motion._flex.x);
            assert(motion._flex.x >= -0.15, 'stacked thumps stay above the lower flex bound');
            if (motion._flex.x === 0.35)
                assert(motion._flex.vel <= 0, 'upper flex bound clears outward velocity');
        }
    }
    assert(peak === 0.35, 'ten rapid thumps peak at the upper flex bound');
    assert(!motion.advance(1470), 'stacked thumps stop within 1.5 s of the last hit');
    assert(motion._flex.x === 0 && motion._flex.vel === 0, 'settled thumps reset to exact rest');
}

function checkHeadphones() {
    checkHeadphoneSpring();
    const tolerance = {mean: 0.5, peak: 20};
    for (const name of ['audio-headphones-symbolic', 'audio-headset-symbolic']) {
        assert(isHeadphoneIcon(name) && volumeState(name) === -1, `${name} selects H5`);
        const motion = new HeadphoneMotion(name);
        const svg = Rsvg.Handle.new_from_file(`${DEVICES}/${name}.svg`);
        const start = {level: 0.3, muted: false};
        const muted = {...start, muted: true};
        const rest = raster(cr => renderSvg(cr, svg, name));
        const mutedRest = slashedSvg(svg, name, 1);
        motion.snap(start);
        compare(frame(motion), rest, `${name} rest matches Adwaita`, tolerance);
        compare(frame(motion, true), frame(motion), `${name} mirrors in RTL`, {...tolerance, mirror: true});

        motion.setTarget({...start, level: 0.5});
        assert(motion.advance(32), `${name} is flexing after a step`);
        const f = motion._flex.x;
        const flexed = raster(cr => {
            cr.translate(SIZE / 2, 9 * SIZE / 16);
            cr.scale(1 + f, 1 - 0.45 * f);
            cr.translate(-SIZE / 2, -9 * SIZE / 16);
            renderSvg(cr, svg, name);
        });
        compare(frame(motion), flexed, `${name} stretches about (8, 9)`, tolerance);
        compare(frame(motion, true), frame(motion), `${name} flex mirrors in RTL`, {...tolerance, mirror: true});
        motion.snap(start);
        assert(!motion.advance(0), `${name} snap stops an active spring`);
        compare(frame(motion), rest, `${name} snap restores the Adwaita rest frame`, tolerance);

        motion.setTarget(muted);
        assert(motion.advance(120), `${name} mute slash is in flight at 120 ms`);
        const partial = frame(motion);
        compare(partial, slashedSvg(svg, name, 0.875), `${name} slash eases out cubically`, tolerance);
        motion.setTarget(start);
        assert(motion.advance(0), `${name} can reverse its mute slash`);
        compare(frame(motion), partial, `${name} slash retargets from its current value`);
        motion.setTarget(muted);
        assert(!motion.advance(240), `${name} completes the mute slash at 240 ms`);
        compare(frame(motion), mutedRest, `${name} completed slash matches the muted rest frame`, tolerance);
        compare(frame(motion, true), frame(motion), `${name} mute slash mirrors in RTL`,
            {...tolerance, mean: 1, mirror: true});
        motion.setTarget({...muted, level: 1});
        assert(!motion.advance(0), `${name} does not thump while muted`);
        motion.setTarget({...start, level: 1});
        assert(motion.advance(120), `${name} slash animates on unmute`);
        assert(motion._flex.x === 0, `${name} unmute uses the level set while muted`);
        motion.snap(muted);
        assert(!motion.advance(0), `${name} snap stops active motion`);
        compare(frame(motion), mutedRest, `${name} snap paints the muted rest immediately`, tolerance);
        motion.snap({level: 0, muted: false});
        compare(frame(motion), mutedRest, `${name} shows the slash at zero level`, tolerance);
    }
    print('PASS: Adwaita headphone and headset rests, bass punch spring, mute slash, snap and RTL');
}

function unrotatedSun(level) {
    return raster(cr => {
        cr.scale(SIZE / 16, SIZE / 16);
        cr.arc(8, 8, 4, 0, 2 * Math.PI);
        cr.fill();
        cr.setLineWidth(2);
        cr.setLineCap(Cairo.LineCap.ROUND);
        for (let i = 0; i < 8; i++) {
            const angle = i * Math.PI / 4;
            const end = 6 + Math.max(0.02, level);
            cr.moveTo(8 + Math.cos(angle) * 6, 8 + Math.sin(angle) * 6);
            cr.lineTo(8 + Math.cos(angle) * end, 8 + Math.sin(angle) * end);
        }
        cr.stroke();
    });
}

function checkSun() {
    const sun = new SunMotion();
    const aliasTolerance = {mean: 0.5, peak: 18};
    for (const level of [0, 0.5, 1]) {
        sun.snap(level);
        compare(frame(sun), unrotatedSun(level), `${level} snaps to its unrotated rest frame`, aliasTolerance);
    }
    const full = frame(sun);
    sun.snap(0);
    sun.setTarget(1);
    assert(sun.advance(250), 'spring still has residual motion at 250 ms');
    const radius = 6 + sun._ray.x;
    const tipError = Math.hypot(radius * Math.cos(sun._angle.x) + 7, radius * Math.sin(sun._angle.x));
    assert(tipError * SIZE / 16 < 0.5, 'sun ray tips settle within half a pixel by 250 ms at 24 px');
    assert(!sun.advance(400), 'sun reaches the spring stop thresholds');
    assert(sun._angle.x === Math.PI && sun._ray.x === 1 && !sun._angle.vel && !sun._ray.vel,
        'settled spring snaps exactly to the target');
    compare(frame(sun), full, 'settled sun paints the exact rest frame');

    sun.snap(0.2);
    sun.setTarget(0.9);
    assert(sun.advance(75), 'sun rotates through an asymmetric frame');
    compare(frame(sun, true), frame(sun), 'sun mirrors its rotation in RTL', {...aliasTolerance, mirror: true});
    sun.snap(1);
    compare(frame(sun), full, 'snap interrupts active motion immediately');
    assert(!sun.advance(0), 'snap leaves no active motion');
    print('PASS: sun rest symmetry, spring convergence, snap and RTL rotation');
}

function checkMicrophone() {
    const mic = new MicMotion();
    const tolerance = {mean: 0.5, peak: 20};
    const rests = STATES.map((name, state) => {
        const iconName = `microphone-sensitivity-${name}-symbolic`;
        assert(microphoneState(iconName) === state, `${iconName} maps to state ${state}`);
        mic.snap(state);
        const drawn = frame(mic);
        const svg = Rsvg.Handle.new_from_file(`${STATUS}/${iconName}.svg`);
        // Adwaita cuts the notch by hand. M4 clears a 4.2-unit stroke around the cross.
        compare(drawn, raster(cr => renderSvg(cr, svg, iconName)), `${iconName} matches Adwaita`,
            state === 0 ? {mean: 4, peak: 150} : tolerance);
        compare(frame(mic, true), drawn, `${iconName} mirrors in RTL`, {...tolerance, mirror: true});
        return drawn;
    });
    for (const name of ['audio-input-microphone-symbolic', 'audio-headset-symbolic', null])
        assert(microphoneState(name) === -1, `${name} passes through the microphone glyph`);

    for (let from = 0; from < rests.length; from++) {
        for (let to = 0; to < rests.length; to++) {
            if (from === to)
                continue;
            const label = `mic ${STATES[from]} to ${STATES[to]}`;
            mic.snap(from);
            mic.setTarget(to);
            assert(mic.advance(0), `${label} starts motion`);
            compare(frame(mic), rests[from], `${label} starts on its rest frame`);
            mic.advance(24);
            assert(Math.sign(mic._nod.x) === (from === 0 ? -1 : to === 0 ? 1 : 0),
                `${label} nods only when mute flips, in the direction of the kick`);
            assert(!mic.advance(976), `${label} settles within 1 s`);
            compare(frame(mic), rests[to], `${label} ends on its rest frame`);

            mic.snap(from);
            mic.setTarget(to);
            assert(mic.advance(91), `${label} is still in flight`);
            const before = frame(mic);
            mic.setTarget(from);
            assert(mic.advance(0), `${label} retarget stays active`);
            compare(frame(mic), before, `${label} retargets continuously`);
            assert(!mic.advance(1000), `${label} retarget settles within 1 s`);
            compare(frame(mic), rests[from], `${label} retarget ends on its rest frame`);
        }
    }

    mic.snap(3);
    mic.setTarget(0, ms => 2 * ms);
    assert(mic.advance(200) && mic._fill.v === 9.75 && mic._cross.v < 0.875,
        'mic fill and cross use separate, adjusted cubic tweens');
    assert(mic.advance(280) && mic._fill.v === 11 && mic._cross.v === 1,
        'adjusted cross finishes at 480 ms while the nod settles');
    mic.setTarget(3, () => 0);
    assert(!mic.advance(0), 'mic snaps with animations off');
    compare(frame(mic), rests[3], 'mic snap paints the exact rest frame');
    print('PASS: Adwaita microphone rests, mute nod, all transitions and retargets');
}

function checkKeyboard() {
    const keyboard = new KeyboardMotion();
    const iconName = 'keyboard-brightness-symbolic';
    const svg = Rsvg.Handle.new_from_file(`${STATUS}/${iconName}.svg`);
    const tolerance = {mean: 0.5, peak: 20};
    keyboard.snap(1);
    const full = frame(keyboard);
    compare(full, raster(cr => renderSvg(cr, svg, iconName)), 'keyboard at full light matches Adwaita', tolerance);

    keyboard.snap(0);
    const off = frame(keyboard);
    const faintDots = raster(cr => {
        cr.save();
        cr.rectangle(4.8 * SIZE / 16, 9 * SIZE / 16, 6.4 * SIZE / 16, 3 * SIZE / 16);
        cr.clip();
        renderSvg(cr, svg, iconName);
        cr.restore();
        cr.scale(SIZE / 16, SIZE / 16);
        cr.setSourceRGBA(1, 1, 1, 0.35);
        for (const angle of [Math.PI, 1.25 * Math.PI, 1.5 * Math.PI, 1.75 * Math.PI, 0]) {
            cr.newSubPath();
            cr.arc(8 + 6.5 * Math.cos(angle), 11 + 6.5 * Math.sin(angle), 1, 0, 2 * Math.PI);
        }
        cr.fill();
    });
    compare(off, faintDots, 'keyboard at zero has the key and five faint round dots', tolerance);
    keyboard.snap(1 / 3);
    const third = frame(keyboard);
    for (let y = 0; y < SIZE; y++) {
        for (let x = 0; x < SIZE; x++) {
            const side = y >= 14 && (x < 6 || x >= 18);
            assert(third.pixel(x, y)[3] === (side ? full : off).pixel(x, y)[3],
                `only the side rays grow at one-third (${x}, ${y})`);
        }
    }

    keyboard.snap(0);
    keyboard.setTarget(1);
    assert(keyboard.advance(0), 'keyboard begins moving without jumping');
    compare(frame(keyboard), off, 'keyboard starts from its rest frame');
    assert(keyboard.advance(75), 'keyboard spring passes through a partial frame');
    const before = frame(keyboard);
    const {x, vel} = keyboard._level;
    compare(frame(keyboard, true), before, 'keyboard mirrors in RTL', {...tolerance, mirror: true});
    keyboard.setTarget(0);
    assert(keyboard.advance(0) && keyboard._level.x === x && keyboard._level.vel === vel,
        'keyboard retarget preserves position and velocity');
    compare(frame(keyboard), before, 'keyboard retarget does not jump');
    assert(!keyboard.advance(1000), 'keyboard retarget settles within 1 s');
    compare(frame(keyboard), off, 'keyboard returns to its exact zero-level frame');

    keyboard.setTarget(1, ms => ms / 2);
    assert(keyboard.advance(37.5) && Math.abs(keyboard._level.x - x) < 1e-9,
        'keyboard spring honors adjusted time and substeps');
    keyboard.setTarget(1, () => 0);
    assert(!keyboard.advance(0), 'keyboard snaps with animations off');
    compare(frame(keyboard), full, 'keyboard snap paints the exact full-level frame');
    print('PASS: Adwaita keyboard light, ray order, spring retarget, snap and RTL');
}

try {
    checkVolume();
    checkSun();
    checkHeadphones();
    checkMicrophone();
    checkKeyboard();
} finally {
    GLib.rmdir(directory);
}
