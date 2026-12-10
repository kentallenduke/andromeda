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

// Run the painter and geometry with no Shell imports.
const file = Gio.File.new_for_uri(import.meta.url).get_parent().resolve_relative_path('../features/battery.js');
const source = new TextDecoder().decode(file.load_contents(null)[1]);
const batteryModule = source.replace(/^import[^;]+;\n/gm, '').replace(/^export /gm, '');
let panelHeight;
const main = {panel: {get_transformed_extents: () => ({get_y: () => 0, get_height: () => panelHeight})}};
const {BatteryFeature, paintBattery} = new Function('Cairo', 'batteryColors', 'Main',
    `${batteryModule}\nreturn {BatteryFeature, paintBattery};`)(Cairo, batteryColors, main);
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

const feature = new BatteryFeature();
const icon = (found, height) => ({
    get_stage: () => true,
    get_theme_node: () => ({
        lookup_length(property, inherit) {
            equal([property, inherit], ['-andromeda-battery-height', false], 'Battery height lookup');
            return [found, height];
        },
    }),
});
equal(feature._iconHeight(icon(false, 0), 13), 13, 'The unstyled Quick Settings icon uses the default height');
equal(feature._iconHeight(icon(true, 17.5), 13), 18, 'The styled icon rounds the theme height');

feature._chipState = {level: 60, attribution: 'bolt', profile: 'charging', glyphs: []};
feature._batteryWidth = 31;
feature._chipWidth = feature._pillWidth = 56;
feature._contentAlpha = 1;
feature._rtl = false;
feature._indicators = {
    translation_x: 0,
    get_transformed_extents: () => ({get_x: () => 0, get_width: () => 100}),
};
for (const [scale, iconHeight, barHeight, size, paintScale] of [
    [1, 13, 32, [56, 24], 1],
    [2, 26, 64, [112, 48], 2],
    [1, 12, 32, [56, 24], 1],
    [1, 15, 32, [65, 28], 15 / 13],
    [1, 26, 31.75, [72, 31], 31 / 24],
    [2, 48, 65.75, [152, 65], 65 / 24],
]) {
    panelHeight = barHeight;
    feature._themeContext = {scale_factor: scale};
    feature._icon = icon(true, iconHeight);
    const scales = [];
    feature._chip = {
        mapped: true,
        get_stage: () => true,
        get_theme_node: () => ({get_foreground_color: () => ({...black, alpha: 255})}),
        get_context() {
            const context = new Cairo.Context(new Cairo.ImageSurface(Cairo.Format.ARGB32, ...this.size));
            const scaleContext = context.scale.bind(context);
            context.scale = (x, y) => {
                scales.push([x, y]);
                scaleContext(x, y);
            };
            return context;
        },
        set_size(...dimensions) { this.size = dimensions; },
        set_position() {},
        queue_repaint() {},
    };
    feature._syncChipGeometry();
    equal(feature._chip.size, size, `Chip size at scale ${scale} with icon height ${iconHeight}`);
    feature._repaintChip();
    equal(scales, [[paintScale, paintScale], [1, 1]],
        `Chip drawing scale at scale ${scale} with icon height ${iconHeight}`);
}

print('PASS: battery theme height fallback and proportional charging chip sizing');
