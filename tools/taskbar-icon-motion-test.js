import Cairo from 'cairo';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {deskNumberRoll, DESK_NUMBER_ROLL, draw, MOTIONS} from '../lib/taskbarIconMotion.js';
import {pngPixels} from './probe/probe-ext/lottiePixels.js';
import {isUserSession} from '../lib/sessionMode.js';

const color = {red: 190, green: 190, blue: 190, alpha: 255};
const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const directory = GLib.dir_make_tmp('andromeda-taskbar-icons-XXXXXX');
const path = `${directory}/glyph.png`;

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

function checkPairingTriggers() {
    const source = new TextDecoder().decode(root.resolve_relative_path('features/taskbar.js').load_contents(null)[1]);
    const method = source.match(/^    syncPhone\(\) \{[\s\S]*?^    }/m)[0];
    const {syncPhone} = new Function('isUserSession', 'Main', `return {${method}};`)(isUserSession, {sessionMode: {currentMode: 'user'}});
    const cases = [
        ['phone', 'connected', 'phone', undefined],
        ['mobile-off', 'disconnected', 'mobile-off', undefined],
        ['add-to-home-screen', 'discover', 'add-to-home-screen', 'arrive'],
        ['add-to-home-screen', 'pairing', 'add-to-home-screen', undefined],
        ['mobile-off', 'disconnected', 'add-to-home-screen', 'arrive'],
        ['phone', 'connected', 'add-to-home-screen', 'arrive', 'discover'],
        ['mobile-off', 'disconnected', 'phone', 'connect'],
        ['phone', 'connected', 'mobile-off', 'disconnect'],
        ['add-to-home-screen', 'discover', 'phone', 'paired'],
        ['add-to-home-screen', 'discover', 'mobile-off', undefined],
    ];
    for (const [previousGlyph, previousState, glyph, key, state = 'pairing'] of cases) {
        const played = [];
        const phone = {_enabled: true, panelOpen: false, view: {name: 'Phone Link', glyph, state}};
        const bar = {
            feature: {_extension: {_features: new Map([['phone', phone]])}},
            phone: {checked: false, mapped: true}, phoneSlot: {visible: true},
            _phoneIcon: previousGlyph, _phoneViewState: previousState,
            _phoneMotion: {stop() {}},
            _setPhoneGlyph(value) { this._phoneIcon = value; },
            playPhoneMotion(motion, value) { played.push(motion); this._setPhoneGlyph(value); },
        };
        syncPhone.call(bar);
        assert(played.length === (key ? 1 : 0) && played[0] === key && bar._phoneIcon === glyph,
            `${previousState} → ${state}, ${previousGlyph} → ${glyph}: expected ${key ?? 'no motion'}, got ${played}`);
    }
}

function checkDeferredGlyphs() {
    const source = new TextDecoder().decode(root.resolve_relative_path('features/taskbar.js').load_contents(null)[1]);
    const glyphs = source.match(/new \w+\(\{style_class: 'andromeda-taskbar-launcher-glyph'/g);
    assert(glyphs?.length === 4 && glyphs.every(glyph => glyph.startsWith('new DeskIcon(')),
        'Apps, Phone Link and both types of desk glyph use the idle scale refresh');
}

function rasterize(size, render) {
    // Leave room for hops and pings outside the nominal glyph box.
    const surface = new Cairo.ImageSurface(Cairo.Format.ARGB32, size + 16, size + 16);
    const cr = new Cairo.Context(surface);
    try {
        cr.translate(8, 8);
        render(cr);
        surface.writeToPNG(path);
    } finally {
        cr.$dispose();
    }
    return pngPixels(GLib.file_get_contents(path)[1]);
}

function rasterDifference(a, b) {
    let difference = 0;
    let ink = 0;
    for (let y = 0; y < a.height; y++) {
        for (let x = 0; x < a.width; x++) {
            const [r, g, blue, alpha] = a.pixel(x, y);
            const [expectedR, expectedG, expectedBlue, expectedAlpha] = b.pixel(x, y);
            // Compare premultiplied pixels so RGB rounding at nearly clear edges
            // carries the same weight it does when composited on the pill.
            difference += Math.abs(alpha - expectedAlpha);
            difference += (Math.abs(r * alpha - expectedR * expectedAlpha) +
                Math.abs(g * alpha - expectedG * expectedAlpha) +
                Math.abs(blue * alpha - expectedBlue * expectedAlpha)) / 255;
            ink += 4 * Math.max(alpha, expectedAlpha);
        }
    }
    return difference / ink;
}

const rest = glyph => ({id: {'apps-search': 'L1', 'desk-switcher': 'S1'}[glyph] ?? 'P3', glyph});
const transitions = [
    ['L1', 'open', 520, 'apps-search', 'apps-search'],
    ['L1', 'close', 320, 'apps-search', 'apps-search'],
    ['P3', 'open', 480, 'phone', 'phone'],
    ['P3', 'close', 320, 'phone', 'phone'],
    ['P4', 'connect', 780, 'mobile-off', 'phone'],
    ['P4', 'disconnect', 320, 'phone', 'mobile-off'],
    ['P6', 'arrive', 520, 'phone', 'add-to-home-screen'],
    ['P6', 'paired', 800, 'add-to-home-screen', 'phone'],
    ['P5', 'note', 750, 'phone', 'phone'],
];
// Rev 2: the desk pill, drawn on its 20 px grid.
const deskTransitions = [
    ['S1', 'next', 460], ['S1', 'previous', 460], ['M1', 'open', 520], ['M1', 'close', 320],
    ['N1', 'add', 560], ['R1', 'remove', 600],
];

try {
    checkPairingTriggers();
    checkDeferredGlyphs();
    for (const [key, {duration, frame}] of Object.entries(MOTIONS.L1)) {
        for (const t of [0, duration]) {
            const {k, h} = frame(t);
            assert(k === 1 && h === 1, `L1 ${key} frame math reaches rest at ${t}ms`);
        }
    }
    const {k, h} = MOTIONS.L1.open.frame(200);
    assert(h <= 0.03, 'L1 open retracts the handle at 200ms');
    let Rsvg;
    try {
        ({default: Rsvg} = await import('gi://Rsvg'));
    } catch (error) {
        print(`Taskbar icon motion: SKIP shipped SVG comparison (${error.message})`);
    }

    for (const glyphPx of [24, 40, 48]) {
        const frame = options => rasterize(glyphPx, cr => draw(cr, {...options, color, glyphPx}));
        const glyphs = ['apps-search', 'phone', 'mobile-off', 'add-to-home-screen'];
        const resting = Object.fromEntries(glyphs.map(glyph => [glyph, frame(rest(glyph))]));
        const retracted = frame({id: 'L1', key: 'open', t: 200});
        const tip = (retracted.width - glyphPx) / 2 + Math.floor((21.2 + (16.3 - 12) * (k - 1)) * glyphPx / 24);
        assert(retracted.pixel(tip, tip)[3] === 0, `L1 open at 200ms leaves the handle tip clear at ${glyphPx}px`);

        const checkTransition = (id, key, duration, from, to, options = {}) => {
            const label = `${id} ${key} ${from} → ${to} at ${glyphPx}px`;
            assert(MOTIONS[id][key].duration === duration, `${label}: duration`);
            const at = t => frame({id, key, t, ...options});
            assert(rasterDifference(at(0), resting[from]) === 0, `${label}: starts at ${from}`);
            assert(rasterDifference(at(duration), resting[to]) === 0, `${label}: ends at ${to}`);
            const moving = at(duration / 2);
            assert(moving.count > 0 && rasterDifference(moving, resting[from]) > 0,
                `${label}: middle frame paints motion`);
        };

        for (const [id, key, duration, from, to] of transitions)
            checkTransition(id, key, duration, from, to);
        for (const glyph of ['mobile-off', 'add-to-home-screen']) {
            checkTransition('P3', 'open', 480, glyph, glyph, {glyph});
            checkTransition('P3', 'close', 320, glyph, glyph, {glyph});
        }
        checkTransition('P6', 'arrive', 520, 'mobile-off', 'add-to-home-screen', {from: 'mobile-off'});
        checkTransition('P6', 'arrive', 520, 'add-to-home-screen', 'add-to-home-screen',
            {from: 'add-to-home-screen'});

        if (!Rsvg)
            continue;
        for (const glyph of glyphs) {
            const file = root.resolve_relative_path(`icons/${glyph}-symbolic.svg`);
            const handle = Rsvg.Handle.new_from_file(file.get_path());
            const viewport = new Rsvg.Rectangle({x: 0, y: 0, width: glyphPx, height: glyphPx});
            const expected = rasterize(glyphPx, cr => handle.render_document(cr, viewport));
            const difference = rasterDifference(resting[glyph], expected);
            assert(difference <= 0.005, `${glyph} at ${glyphPx}px differs from its SVG by ${difference}`);
        }
    }
    for (const glyphPx of [20, 40, 60]) {
        const frame = options => rasterize(glyphPx, cr => draw(cr, {...options, color, glyphPx}));
        const resting = frame(rest('desk-switcher'));
        for (const [id, key, duration] of deskTransitions) {
            const label = `${id} ${key} at ${glyphPx}px`;
            assert(MOTIONS[id][key].duration === duration, `${label}: duration`);
            const at = t => frame({id, key, t});
            // The frame math itself lands on rest, not only draw()'s end clamp.
            assert(rasterDifference(at(0.001), resting) < 0.002, `${label}: starts at rest`);
            assert(rasterDifference(at(duration - 0.001), resting) < 0.002, `${label}: ends at rest`);
            const moving = at(duration / 2);
            assert(moving.count > 0 && rasterDifference(moving, resting) > 0.02, `${label}: middle frame paints motion`);
        }
        if (Rsvg) {
            const handle = Rsvg.Handle.new_from_file(root.resolve_relative_path('icons/desk-switcher-symbolic.svg').get_path());
            const viewport = new Rsvg.Rectangle({x: 0, y: 0, width: glyphPx, height: glyphPx});
            const difference = rasterDifference(resting, rasterize(glyphPx, cr => handle.render_document(cr, viewport)));
            assert(difference <= 0.005, `desk-switcher at ${glyphPx}px differs from its SVG by ${difference}`);
        }
    }
    for (const direction of [1, -1]) {
        const start = deskNumberRoll(0, direction);
        const end = deskNumberRoll(DESK_NUMBER_ROLL, direction);
        assert(start.newY === direction && start.newOpacity === 0 && start.oldY === 0 &&
            start.oldOpacity === 1, `roll ${direction} starts on the old text`);
        assert(end.newY === 0 && end.newOpacity === 1 && end.oldOpacity === 0, `roll ${direction} ends on the new text`);
    }
    print('Taskbar icon motion: pairing triggers, transition endpoints and rest glyphs pass');
} finally {
    GLib.unlink(path);
    GLib.rmdir(directory);
}
