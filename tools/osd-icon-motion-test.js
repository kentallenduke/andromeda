// Display-free checks for spec 137's on-screen display icons.
import Cairo from 'cairo';
import GLib from 'gi://GLib';
import Rsvg from 'gi://Rsvg?version=2.0';

import {ICON_POP, ICON_SHAKE, osdIconMotion, osdLabel, paintOsdIcon} from '../lib/osdIconMotion.js';
import {pngPixels} from './probe/probe-ext/lottiePixels.js';

const SIZE = 40;
const ADWAITA = '/usr/share/icons/Adwaita/symbolic';
const directory = GLib.dir_make_tmp('andromeda-osd-motion-XXXXXX');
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

function frame(motion, t) {
    return raster(cr => {
        cr.scale(SIZE / 16, SIZE / 16);
        paintOsdIcon(cr, motion, t);
    });
}

function difference(a, b) {
    let total = 0;
    for (let y = 0; y < SIZE; y++) {
        for (let x = 0; x < SIZE; x++)
            total += Math.abs(a.pixel(x, y)[3] - b.pixel(x, y)[3]);
    }
    return total / SIZE ** 2;
}

try {
    for (const [name, opposite, folder] of [
        ['airplane-mode-symbolic', 'airplane-mode-disabled-symbolic', 'status'],
        ['airplane-mode-disabled-symbolic', 'airplane-mode-symbolic', null],
        ['bluetooth-active-symbolic', 'bluetooth-disabled-symbolic', 'status'],
        ['bluetooth-disabled-symbolic', 'bluetooth-active-symbolic', null],
        ['input-touchpad-symbolic', 'touchpad-disabled-symbolic', 'devices'],
        ['touchpad-disabled-symbolic', 'input-touchpad-symbolic', null],
        ['rotation-locked-symbolic', 'rotation-allowed-symbolic', 'status'],
        ['rotation-allowed-symbolic', 'rotation-locked-symbolic', 'status'],
        ['notifications-disabled-symbolic', 'preferences-system-notifications-symbolic', null],
        ['preferences-system-notifications-symbolic', 'notifications-disabled-symbolic', null],
        ['media-eject-symbolic', null, 'actions'],
        ['edit-copy-symbolic', null, 'actions'],
    ]) {
        const motion = osdIconMotion(name);
        const duration = motion.definition.duration(motion.to, motion.from);
        const rest = frame(motion, duration);
        // The slashed icons share Andromeda's own slash, so only the others match Adwaita.
        if (folder) {
            const svg = Rsvg.Handle.new_from_file(`${ADWAITA}/${folder}/${name}.svg`);
            const stock = raster(cr => svg.render_document(cr, new Rsvg.Rectangle({x: 0, y: 0, width: SIZE, height: SIZE})));
            const error = difference(rest, stock);
            assert(error < 1.5, `${name} rests as Adwaita draws it (${error.toFixed(2)})`);
        }
        if (opposite) {
            const other = osdIconMotion(opposite);
            assert(!motion.event && difference(frame(motion, 0), frame(other, Infinity)) === 0,
                `${name} starts from ${opposite}`);
        } else {
            assert(motion.event, `${name} plays on every request`);
        }
        let moved = 0;
        for (let t = 20; t < duration; t += 20)
            moved = Math.max(moved, difference(frame(motion, t), rest));
        assert(moved > 4, `${name} visibly moves (${moved.toFixed(2)})`);
        const settled = difference(frame(motion, duration - 1), rest);
        assert(settled < 1, `${name} settles without a jump (${settled.toFixed(2)})`);
    }
    for (const name of ['input-tablet-symbolic', 'media-skip-forward-symbolic', undefined])
        assert(osdIconMotion(name) === null, `${name} keeps its texture`);
    assert(['input-touchpad', 'touchpad-disabled', 'rotation-locked', 'rotation-allowed', 'media-eject', 'input-tablet']
        .map(name => osdLabel(`${name}-symbolic`)).join() ===
        'Touchpad Enabled,Touchpad Disabled,Rotation Locked,Rotation Unlocked,Eject,',
    'the displays GNOME sends without text say what they are');
    for (const motion of [ICON_POP, ICON_SHAKE]) {
        const {x, scale, opacity} = motion.at(motion.duration);
        assert(x === 0 && scale === 1 && opacity === 1, 'a texture motion ends at rest');
    }
    assert(ICON_POP.at(0).opacity === 0 && ICON_SHAKE.at(0).x === 0 && ICON_SHAKE.at(70).x === 1.9,
        'the pop starts hidden and the shake starts in place');
    print('PASS: on-screen display icons start, move, settle and rest on the stock icons');
} finally {
    GLib.rmdir(directory);
}
