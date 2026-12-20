import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import PangoCairo from 'gi://PangoCairo';

import {ensureClockFonts} from '../lib/clockFonts.js';
import {CLOCK_FACES, CLOCK_SANS, clockRowsGeometry, clockWeatherSizes} from '../lib/lockClockGeometry.js';
import {LOCK_CLOCK_FACES, clockFaceSize, clockInks, overlapRows, parseClockSettings}
    from '../lib/lockClockFaces.js';
import {TonalPalette} from '../lib/material-color-utilities/palettes/tonal_palette.js';
import {argbFromHex, hexFromArgb} from '../lib/material-color-utilities/utils/string_utils.js';

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

const colors = [
    ['gray', '#b9b9b9', [0, 75, 100], [25, 50, 75]],
    ['red', '#ffa3a7', [20, 76, 95], [45, 51, 70]],
    ['orange', '#f7ac69', [20, 76, 95], [45, 51, 70]],
    ['yellow', '#ffc951', [50, 84, 95], [75, 59, 70]],
    ['green', '#88d86a', [20, 79, 99], [45, 54, 74]],
    ['blue', '#8ec8ff', [20, 76, 95], [45, 51, 70]],
    ['indigo', '#b9aaff', [10, 74, 95], [35, 49, 70]],
    ['violet', '#f6a2ff', [20, 78, 97], [45, 53, 72]],
    ['teal', '#40d9cf', [20, 79, 99], [45, 54, 74]],
];
assert(LOCK_CLOCK_FACES.join(' ') === 'default thin heavy overlap line mono analog weather script bubble',
    'All ten face ids must be supported');
for (const [i, face] of LOCK_CLOCK_FACES.entries()) {
    const color = colors[i]?.[0] ?? 'auto';
    const parsed = parseClockSettings(face, color, 0);
    assert(parsed.face === face && parsed.color === color && parsed.tone === 0,
        `Valid settings must round-trip for ${face}`);
}
for (const invalid of [-1, 101, NaN, 50.5, '75', undefined]) {
    const {face, color, tone} = parseClockSettings('constructor', 'unknown', invalid);
    assert(face === 'default' && color === 'auto' && tone === 75, 'Invalid settings must use defaults');
}
print('Lock clock settings: ten faces, valid values and fallbacks PASS');

assert(clockInks('auto', 75) === null, 'Auto inks come from CSS');
for (const [color, seed, firstTones, secondTones] of colors) {
    const palette = TonalPalette.fromInt(argbFromHex(seed));
    for (const [i, slider] of [0, 75, 100].entries()) {
        const [first, second] = clockInks(color, slider);
        assert(first === hexFromArgb(palette.tone(firstTones[i])) && second === hexFromArgb(palette.tone(secondTones[i])),
            `${color} at ${slider} must yield tones ${firstTones[i]} and ${secondTones[i]}`);
    }
}
print('Lock clock colors: all seeds and both tones at slider 0, 75 and 100 PASS');

for (const [factor, size] of [[1, 158], [0.62, 98], [0.9, 142], [1.7, 269], [0.42, 66], [0.8, 126], [0.95, 150]]) {
    assert(clockFaceSize(158, factor) === size, `Face size factor ${factor} must round to a whole pixel`);
}
const hours = {width: 100, height: 80};
const minutes = {width: 96, height: 75};
const ltr = overlapRows(hours, minutes, false);
const rtl = overlapRows(hours, minutes, true);
assert(ltr.width === 116 && rtl.width === 116 && ltr.height === 133 && rtl.height === 133 &&
    ltr.y[1] === 58 && rtl.y[1] === 58, 'Overlap uses the ink-box union and moves minutes up by 28%');
assert(ltr.x[1] + minutes.width / 2 - (ltr.x[0] + hours.width / 2) === 18 &&
    rtl.x[1] === -ltr.x[1] - minutes.width && rtl.x[0] === -ltr.x[0] - hours.width,
    'Overlap moves the minute ink center 18% of the hours’ ink width and mirrors both rows');
print('Lock clock geometry: face sizes, ink union and RTL offsets PASS');

// Use the real face builder with minimal actors so weather visibility can be tested without a stage.
const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const source = new TextDecoder().decode(root.resolve_relative_path('lib/lockClockFaces.js').load_contents(null)[1]);
class Actor {
    constructor(props) {
        Object.assign(this, {visible: true, children: [], clutter_text: {}}, props);
    }

    add_child(child) { this.children.push(child); child.parent = this; }
    get_parent() { return this.parent; }
    queue_relayout() {}
    set_style(style) { this.style = style; }
}
const createClockFace = new Function('Clutter', 'GObject', 'St', 'Pango', 'CLOCK_FACES', 'CLOCK_SANS',
    'clockFaceSize', 'clockRowsGeometry', 'clockWeatherSizes', 'overlapRows',
    `${source.replace(/^(?:import|export \{).*;\n/gm, '').replace(/^export /gm, '')}\nreturn createClockFace;`)(
    {LayoutManager: class {}, Orientation: {VERTICAL: 1}, ActorAlign: {CENTER: 2}}, {registerClass() {}},
    {Widget: Actor, Label: Actor, BoxLayout: Actor, Icon: Actor}, Pango, CLOCK_FACES, CLOCK_SANS,
    clockFaceSize, clockRowsGeometry, clockWeatherSizes, overlapRows);
const now = GLib.DateTime.new_local(2026, 11, 4, 7, 30, 0);
const line = createClockFace(root.get_path(), 'line', null);
const weather = createClockFace(root.get_path(), 'weather', null);
const [conditions, time] = weather.actor.children;
line.resize(158);
weather.resize(158);
for (const [twelveHour, expected] of [[true, '7:30'], [false, '07:30']]) {
    line.sync(now, twelveHour);
    weather.sync(now, twelveHour, null);
    assert(!conditions.visible && time.children[0].text === expected && line.actor.children[0].text === expected &&
        time.children[0].style === line.actor.children[0].style, 'Weather without data must match line');
}
const icon = {};
weather.sync(now, true, {icon, temperature: '18°'});
assert(conditions.visible && conditions.children[0].gicon === icon &&
    conditions.children[1].children[0].text === '18°', 'Weather uses the badge icon and temperature');
weather.sync(now, true, null);
assert(!conditions.visible, 'Weather falls back to line when data disappears');
print('Lock clock weather: line fallback and badge data PASS');

const fontMap = PangoCairo.FontMap.new();
assert(ensureClockFonts(root.get_path(), fontMap) && ensureClockFonts('/unused', fontMap),
    'Bundled fonts must load only once per font map');
for (const description of ['Caveat Bold 20', 'Fredoka Semi-Bold 20']) {
    const requested = Pango.FontDescription.from_string(description);
    const actual = fontMap.load_font(fontMap.create_context(), requested)?.describe();
    assert(actual?.get_family() === requested.get_family(), `${description} must resolve to the bundled family`);
}
print('Lock clock fonts: Caveat and Fredoka resolve in Pango PASS');
