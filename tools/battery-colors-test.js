import Cairo from 'cairo';
import Gio from 'gi://Gio';

import {batteryColors} from '../lib/batteryColors.js';

function equal(actual, expected, title) {
    if (JSON.stringify(actual) !== JSON.stringify(expected))
        throw new Error(`${title}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

const brown = {red: 0x4f, green: 0x2a, blue: 0x12};
const brownRgb = [0x4f / 255, 0x2a / 255, 0x12 / 255];
const white = {red: 255, green: 255, blue: 255};
const black = {red: 0, green: 0, blue: 0};
const coloredFills = {
    charging: [0x18 / 255, 0xcc / 255, 0x47 / 255, 1],
    error: [1, 0x0e / 255, 0x01 / 255, 1],
    powerSave: [1, 0xc9 / 255, 0x17 / 255, 1],
};

for (const [name, fg, rgb, frameAlpha, coloredGlyphFrameAlpha] of [
    ['brown', brown, brownRgb, 0.2, 0.2],
    ['white', white, [1, 1, 1], 0.45, 0.55],
    ['black', black, [0, 0, 0], 0.2, 0.2],
]) {
    const foreground = [...rgb, 1];
    const frame = [...rgb, frameAlpha];
    equal(batteryColors('default', fg), {
        fill: foreground,
        attribution: foreground,
        backgroundOnly: frame,
        backgroundWithGlyph: [...rgb, 0.55],
        glyph: null,
    }, `Default on ${name} foreground`);
    for (const [profile, fill] of Object.entries(coloredFills)) {
        equal(batteryColors(profile, fg), {
            fill,
            attribution: foreground,
            backgroundOnly: frame,
            backgroundWithGlyph: [...rgb, coloredGlyphFrameAlpha],
            glyph: [0, 0, 0, 0.75],
        }, `${profile} on ${name} foreground`);
    }
}

// Run the painter with Cairo and no Shell imports.
const file = Gio.File.new_for_uri(import.meta.url).get_parent().resolve_relative_path('../features/battery.js');
const source = new TextDecoder().decode(file.load_contents(null)[1]);
const painter = source.slice(source.indexOf('const BODY_WIDTH'), source.indexOf('export function readBatteryState'));
const paintBattery = new Function('Cairo', 'batteryColors',
    `${painter.replaceAll('export function ', 'function ')}\nreturn paintBattery;`)(Cairo, batteryColors);
const cr = new Cairo.Context(new Cairo.ImageSurface(Cairo.Format.ARGB32, 27, 13));
const fills = [];
let color;
const setSourceRGBA = cr.setSourceRGBA.bind(cr);
cr.setSourceRGBA = (...rgba) => {
    color = rgba;
    setSourceRGBA(...rgba);
};
const fill = cr.fill.bind(cr);
cr.fill = () => {
    const operator = cr.getOperator();
    fills.push(operator === Cairo.Operator.CLEAR ? [operator] : [operator, color]);
    fill();
};
try {
    paintBattery(cr, {level: 100, profile: 'default', attribution: null,
        glyphs: [[2, 2, 'M0,0H2V2H0Z']]}, brown, 13);
    equal(fills, [
        [Cairo.Operator.OVER, [...brownRgb, 1]],
        [Cairo.Operator.CLEAR],
        [Cairo.Operator.OVER, [...brownRgb, 0.55]],
    ], 'A full battery paints an opaque body, cut-out digits and a translucent cap');
} finally {
    cr.$dispose();
}

print('PASS: battery foreground colors, profile fills, full battery and cut-out digits');
