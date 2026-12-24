import Cairo from 'cairo';
import Gio from 'gi://Gio';

import {batteryColors} from '../lib/batteryColors.js';
import {Signals} from './widget-test-utils.js';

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
class DrawingArea extends Signals {
    get_stage() { return true; }
    restyle(height, foreground = white) {
        this._theme?.revoke();
        this._theme = Proxy.revocable({
            lookup_length(property, inherit) {
                equal([property, inherit], ['-andromeda-battery-height', false], 'Battery height lookup');
                return [height !== undefined, height];
            },
            get_foreground_color: () => ({...foreground}),
        }, {});
        this.emit('style-changed');
    }
    get_theme_node() { return this._theme.proxy; }
    set_size(...size) { this.size = size; }
    get_parent() { return null; }
    queue_repaint() { this.repaintQueued = true; }
}
const {BatteryFeature, paintBattery} = new Function('Cairo', 'batteryColors', 'Main', 'St', 'Clutter',
    `${batteryModule}\nreturn {BatteryFeature, paintBattery};`)(Cairo, batteryColors, main,
    {DrawingArea}, {ActorAlign: {CENTER: 0}});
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
const drawing = feature._createIcon();
{
    let syncs = 0;
    feature._queueSync = () => syncs++;
    feature._enabled = true;
    feature._themeContext = {scale_factor: 1};
    drawing.restyle(13);
    equal(syncs, 1, 'Restyles sync before the first applied size');
    const state = {attribution: null};
    feature._sizeIcon(drawing, state);
    drawing.restyle(13.1);
    equal(syncs, 1, 'Overview keeps the rounded height and foreground');
    drawing.restyle(13, black);
    equal(syncs, 2, 'A scheme switch changes the foreground without resizing');
    feature._sizeIcon(drawing, state);
    drawing.restyle(13, brown);
    equal(syncs, 3, 'An accent change updates the foreground');
    feature._sizeIcon(drawing, state);
    drawing.restyle(17.5, brown);
    equal(syncs, 4, 'Large Text changes the battery height');
    feature._sizeIcon(drawing, state);
    equal(drawing.size, [37, 18], 'Sizing uses the new rounded height');
    drawing.mapped = true;
    drawing.repaintQueued = false;
    drawing.emit('notify::mapped');
    equal(drawing.repaintQueued, true, 'Mapping still repaints');
    drawing.restyle(16, brown);
    equal(syncs, 5, 'Compact top bar changes the themed height');
    feature._sizeIcon(drawing, state);
    feature._chip = {};
    drawing.restyle(16, brown);
    equal(syncs, 6, 'An active charging chip still refreshes its geometry after restyling');
    feature._chip = null;
    const toggle = feature._createIcon();
    toggle.restyle();
    feature._sizeIcon(toggle, state);
    equal(toggle.size, [27, 13], 'The unstyled Quick Settings icon uses the default height');
    drawing.restyle(16, brown);
    equal(syncs, 7, 'Each drawing remembers its own style');
    feature._themeContext.scale_factor = 2;
    toggle.restyle();
    equal(syncs, 8, 'The fallback height follows the scale factor');
    feature._sizeIcon(toggle, state);
    equal(toggle.size, [54, 26], 'The toggle doubles at scale 2');
    feature._enabled = false;
    feature._themeContext = null;
    drawing.restyle(17.5);
    equal(syncs, 8, 'Restyling during disable does not read the disconnected theme context');
}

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
    drawing.restyle(iconHeight);
    feature._icon = drawing;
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
