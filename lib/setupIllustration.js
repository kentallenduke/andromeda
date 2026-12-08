import Cairo from 'cairo';
import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import PangoCairo from 'gi://PangoCairo';
import St from 'gi://St';

import {ASSISTANTS, paletteRGB} from './assistants.js';
import {cubicBezier} from './easing.js';
import {animationElapsed} from './motion.js';

const SETUP_ROLES = ['primary', 'onPrimary', 'surface', 'onSurface',
    'surfaceContainerHigh', 'surfaceContainerHighest', 'secondaryContainer',
    'onSecondaryContainer', 'outline', 'outlineVariant', 'surfaceVariant', 'onSurfaceVariant', 'tertiary'];

export function setupColors(actor) {
    const node = actor.get_theme_node();
    return Object.fromEntries(SETUP_ROLES.map(role => {
        const [found, color] = node.lookup_color(`-mp-${role}`, true);
        if (!found)
            throw new Error(`Glint setup: missing theme role ${role}`);
        return [role, [color.red / 255, color.green / 255, color.blue / 255]];
    }));
}

export function roundedRect(cr, x, y, width, height, radius) {
    const radii = Array.isArray(radius) ? radius : [radius, radius, radius, radius];
    const [tl, tr, br, bl] = radii.map(r => Math.min(r, width / 2, height / 2));
    cr.newSubPath();
    cr.arc(x + width - tr, y + tr, tr, -Math.PI / 2, 0);
    cr.arc(x + width - br, y + height - br, br, 0, Math.PI / 2);
    cr.arc(x + bl, y + height - bl, bl, Math.PI / 2, Math.PI);
    cr.arc(x + tl, y + tl, tl, Math.PI, Math.PI * 1.5);
    cr.closePath();
}

const WIDTH = 348;
const HEIGHT = 216;
const TAU = Math.PI * 2;
const BLACK = [0, 0, 0];
const WHITE = [1, 1, 1];
const CURSOR_INK = [27 / 255, 27 / 255, 31 / 255];
const SPARKLE_INK = [63 / 255, 99 / 255, 200 / 255];
const clamp = n => Math.max(0, Math.min(1, n));
const progress = (f, start, end) => clamp((f - start) / (end - start));
const round = n => Math.round(n * 100) / 100;
const standard = cubicBezier(0.2, 0, 0, 1);
const travel = cubicBezier(0.24, 0, 0.6, 1);
const depart = cubicBezier(0.3, 0, 0.1, 1);
const draw = cubicBezier(0.4, 0, 0, 0.97);
const drift = cubicBezier(0.4, 0, 0.2, 1);
const bloom = cubicBezier(0.05, 0, 0.1, 1);
const wiggle = cubicBezier(0.3, 0, 0.65, 1);
const back = t => 1 + 3.2 * (t - 1) ** 3 + 2.2 * (t - 1) ** 2;
const quadratic = (a, b, c, t) => (1 - t) ** 2 * a + 2 * (1 - t) * t * b + t * t * c;
const modulo = (n, period) => ((n % period) + period) % period;

const mix = (a, b, t) => a.map((v, i) => Math.round((v + (b[i] - v) * t) * 255) / 255);
const ink = (cr, rgb, alpha = 1) => cr.setSourceRGBA(...rgb, alpha);

function group(cr, alpha, paint) {
    if (alpha === 0)
        return;
    cr.save();
    if (alpha < 1)
        cr.pushGroup();
    paint();
    if (alpha < 1) {
        cr.popGroupToSource();
        cr.paintWithAlpha(alpha);
    }
    cr.restore();
}

function fillRect(cr, x, y, w, h, r, rgb, alpha = 1) {
    if (!alpha)
        return;
    if (r)
        roundedRect(cr, x, y, w, h, r);
    else
        cr.rectangle(x, y, w, h);
    ink(cr, rgb, alpha);
    cr.fill();
}

function outlinedRect(cr, x, y, w, h, r, fill, outline) {
    roundedRect(cr, x, y, w, h, r);
    ink(cr, fill);
    cr.fillPreserve();
    ink(cr, outline);
    cr.setLineWidth(0.75);
    cr.stroke();
}

function strokeRect(cr, x, y, w, h, r, width, source) {
    roundedRect(cr, x, y, w, h, r);
    source();
    cr.setLineWidth(width);
    cr.stroke();
}

function fillCircle(cr, x, y, radius, rgb, alpha) {
    if (!alpha)
        return;
    cr.arc(x, y, radius, 0, TAU);
    ink(cr, rgb, alpha);
    cr.fill();
}

function fillPath(cr, path, rgb, alpha) {
    cr.appendPath(path);
    ink(cr, rgb, alpha);
    cr.fill();
}

function strokePath(cr, path, width, rgb, rounded = true) {
    cr.save();
    cr.appendPath(path);
    ink(cr, rgb);
    cr.setLineWidth(width);
    cr.setLineCap(Cairo.LineCap.ROUND);
    if (rounded)
        cr.setLineJoin(Cairo.LineJoin.ROUND);
    cr.stroke();
    cr.restore();
}

function quadraticTo(cr, x1, y1, x2, y2) {
    const [x0, y0] = cr.getCurrentPoint();
    cr.curveTo(x0 + (x1 - x0) * 2 / 3, y0 + (y1 - y0) * 2 / 3,
        x2 + (x1 - x2) * 2 / 3, y2 + (y1 - y2) * 2 / 3, x2, y2);
}

function lines(cr, [x, y], ...points) {
    cr.moveTo(x, y);
    for (const point of points)
        cr.lineTo(...point);
}

// Reuse the boards' fixed paths across frames, including the open left and right dashes.
const pathContext = new Cairo.Context(new Cairo.ImageSurface(Cairo.Format.ARGB32, 1, 1));
function staticPath(build) {
    pathContext.newPath();
    build(pathContext);
    return pathContext.copyPath();
}

const BANNER_CLIP = staticPath(cr => roundedRect(cr, 0, 0, WIDTH, HEIGHT, 16));
const CURSOR_PATH = staticPath(cr => {
    lines(cr, [1.5, 4.89], [1.5, 19.7]);
    quadraticTo(cr, 1.5, 20.62, 2.33, 20.07);
    cr.lineTo(5.73, 16.94);
    cr.lineTo(8.12, 22.28);
    quadraticTo(cr, 8.49, 23.01, 9.23, 22.64);
    cr.lineTo(10.7, 22);
    quadraticTo(cr, 11.44, 21.63, 11.07, 20.9);
    cr.lineTo(8.68, 15.74);
    cr.lineTo(13.09, 15.74);
    quadraticTo(cr, 14.1, 15.74, 13.37, 14.92);
    cr.lineTo(2.6, 4.34);
    quadraticTo(cr, 1.5, 3.6, 1.5, 4.89);
    cr.closePath();
});
const SPARKLE_PATH = staticPath(cr => {
    cr.moveTo(0, -6.5);
    quadraticTo(cr, 1.04, -1.05, 6.5, 0);
    quadraticTo(cr, 1.04, 1.05, 0, 6.5);
    quadraticTo(cr, -1.04, 1.05, -6.5, 0);
    quadraticTo(cr, -1.04, -1.05, 0, -6.5);
    cr.closePath();
});

function rim(cr, rgb, width) {
    ink(cr, rgb);
    cr.setLineWidth(width);
    cr.setLineJoin(Cairo.LineJoin.ROUND);
    cr.strokePreserve();
}

function cursor(cr, x, y, scale = 1.2) {
    cr.save();
    cr.translate(x, y);
    cr.scale(scale, scale);
    cr.translate(-1.5, -4.2);
    cr.appendPath(CURSOR_PATH);
    rim(cr, WHITE, 1.6);
    ink(cr, CURSOR_INK);
    cr.fill();
    cr.restore();
}

function sparkle(cr, x, y, angle, scale, palette = null, surface = null) {
    if (!scale)
        return;
    cr.save();
    cr.translate(x, y);
    cr.rotate(angle * Math.PI / 180);
    cr.scale(scale, scale);
    cr.appendPath(SPARKLE_PATH);
    if (!palette) {
        rim(cr, WHITE, 1.8);
        ink(cr, SPARKLE_INK);
    } else {
        if (surface)
            rim(cr, surface, 0.8);
        cr.setSource(sparkleGradient(palette, -6.5, -6.5, 13, 13));
    }
    cr.fill();
    cr.restore();
}

function halfRing(x, y, w, h, r) {
    const cx = x + w / 2;
    const paths = [staticPath(cr => {
        cr.moveTo(cx, y);
        cr.arc(x + w - r, y + r, r, -Math.PI / 2, 0);
        cr.arc(x + w - r, y + h - r, r, 0, Math.PI / 2);
        cr.lineTo(cx, y + h);
    }), staticPath(cr => {
        cr.moveTo(cx, y);
        cr.arcNegative(x + r, y + r, r, -Math.PI / 2, -Math.PI);
        cr.arcNegative(x + r, y + h - r, r, Math.PI, Math.PI / 2);
        cr.lineTo(cx, y + h);
    })];
    return {paths, length: w + h - 4 * r + Math.PI * r};
}

const EDGE = halfRing(4, 4, 340, 208, 12);
const POINT_RING = halfRing(35, 39, 134, 94, 12);
const WIGGLE_RING = halfRing(20, 20, 124, 86, 14);
const POINT_LAP = {
    length: 2 * POINT_RING.length,
    paths: [staticPath(cr => {
        cr.appendPath(POINT_RING.paths[0]);
        cr.arc(47, 121, 12, Math.PI / 2, Math.PI);
        cr.arc(47, 51, 12, Math.PI, 3 * Math.PI / 2);
        cr.closePath();
    })],
};

function dashed(cr, {paths, length}, width, dash, gap, offset, source) {
    cr.save();
    source();
    cr.setLineWidth(width);
    cr.setLineCap(gap === null ? Cairo.LineCap.BUTT : Cairo.LineCap.ROUND);
    cr.setDash(gap === null ? [length] : [dash * length, gap * length], offset * length);
    for (const path of paths) {
        cr.appendPath(path);
        cr.stroke();
    }
    cr.restore();
}

function endpoints(x, y, rx, ry, angle) {
    const dx = rx * Math.cos(angle), dy = ry * Math.sin(angle);
    return [round(x - dx), round(y - dy), round(x + dx), round(y + dy)];
}

function paletteGradient(palette, points, alpha) {
    const gradient = new Cairo.LinearGradient(...points);
    for (let i = 0; i <= 4; i++)
        gradient.addColorStopRGBA(i / 4, ...palette[i % 4], alpha);
    return gradient;
}

function sparkleGradient(palette, x, y, w, h, alpha = 1) {
    // A diagonal in SVG bounding-box space is stretched into the shape's user space.
    const sum = w * w + h * h;
    const gradient = new Cairo.LinearGradient(x, y, x + 2 * w * h * h / sum, y + 2 * h * w * w / sum);
    gradient.addColorStopRGBA(0, ...palette[2], alpha);
    gradient.addColorStopRGBA(0.5, ...palette[1], alpha);
    gradient.addColorStopRGBA(1, ...palette[0], alpha);
    return gradient;
}

function glow(cr, x, y, r, rgb, alpha) {
    if (!alpha)
        return;
    const gradient = new Cairo.RadialGradient(x, y, 0, x, y, r);
    gradient.addColorStopRGBA(0, ...rgb, 0.42 * alpha);
    gradient.addColorStopRGBA(1, ...rgb, 0);
    cr.setSource(gradient);
    cr.arc(x, y, r, 0, TAU);
    cr.fill();
}

function burst(cr, x, y, r, width, palette, alpha) {
    if (!alpha)
        return;
    cr.arc(x, y, r, 0, TAU);
    cr.setSource(sparkleGradient(palette, x - r, y - r, r * 2, r * 2, alpha));
    cr.setLineWidth(width);
    cr.stroke();
}

// These strokes are shared by Point A and Wiggle A; each board supplies its own reveal.
function edgeLight(cr, c, points, off, edge, halo, inner, middle, crest = 0, crestOff = 0) {
    if (inner)
        strokeRect(cr, 10, 10, 328, 196, 6, 3, () => cr.setSource(paletteGradient(c.palette, points, inner)));
    if (middle)
        strokeRect(cr, 7, 7, 334, 202, 9, 3, () => cr.setSource(paletteGradient(c.palette, points, middle)));
    if (halo && off < 1)
        dashed(cr, EDGE, 3.5, 1, null, off, () => cr.setSource(paletteGradient(c.palette, points, halo)));
    if (edge && off < 1)
        dashed(cr, EDGE, 1, 1, null, off, () => ink(cr, c.comet, edge));
    if (crest)
        dashed(cr, EDGE, 3.6, 0.06, 2, crestOff, () => ink(cr, c.comet, crest));
}

function pictureHills(cr, points, right, bottom, radius, rightY) {
    lines(cr, ...points);
    quadraticTo(cr, right, bottom, right - radius, bottom);
    const left = points[0][0];
    cr.lineTo(left + radius, bottom);
    quadraticTo(cr, left, bottom, left, rightY);
    cr.closePath();
}

const POINT_BACK_HILLS = staticPath(cr => pictureHills(cr,
    [[40, 121], [86, 97], [128, 113], [164, 100], [164, 119]], 164, 128, 10, 119));
const POINT_FRONT_HILLS = staticPath(cr => pictureHills(cr,
    [[40, 114], [70, 84], [96, 107], [116, 92], [164, 119]], 164, 128, 10, 119));
const WIGGLE_BACK_HILLS = staticPath(cr => pictureHills(cr,
    [[24, 96], [66, 72], [104, 88], [140, 76], [140, 93]], 140, 102, 9, 93));
const WIGGLE_FRONT_HILLS = staticPath(cr => pictureHills(cr,
    [[24, 88], [52, 60], [76, 82], [94, 68], [140, 96]], 140, 102, 9, 93));
const PROMPT_HILLS = staticPath(cr => pictureHills(cr,
    [[163, 98], [172, 88], [179, 95], [184, 91], [191, 98], [191, 99]], 191, 105, 6, 99));
const BUBBLE_HILLS = staticPath(cr => pictureHills(cr,
    [[290, 106], [299, 97], [306, 104], [311, 100], [320, 107]], 320, 111, 4, 107));
const PROMPT_PLUS = staticPath(cr => {
    lines(cr, [210, 86.5], [210, 95.5]);
    lines(cr, [205.5, 91], [214.5, 91]);
});
const PROMPT_EXPAND = staticPath(cr => {
    lines(cr, [298, 87], [304, 81]);
    lines(cr, [299.5, 81], [304, 81], [304, 85.5]);
});
const PROMPT_CLOSE = staticPath(cr => {
    lines(cr, [316, 81], [322, 87]);
    lines(cr, [322, 81], [316, 87]);
});
const PROMPT_SEND = staticPath(cr => {
    lines(cr, [312, 112.5], [324, 118], [312, 123.5], [314.5, 118]);
    cr.closePath();
});
const CHIP_ARROW = staticPath(cr => {
    lines(cr, [165, 143], [165, 146]);
    quadraticTo(cr, 165, 148.5, 167.5, 148.5);
    cr.lineTo(172.5, 148.5);
    lines(cr, [170.5, 146], [173, 148.5], [170.5, 151]);
});
pathContext.$dispose();

const POINT_ROWS = [[50, 124], [64, 108], [78, 118], [92, 84]];
const WIGGLE_ROWS = [[124, 92], [138, 76], [152, 84], [166, 52]];
const CHIPS = [
    {y: 136, width: 92, cx: 202, start: 72, text: 'What is this?'},
    {y: 160, width: 86, cx: 199, start: 76, text: 'Explain this'},
    {y: 184, width: 84, cx: 198, start: 80, text: 'Find similar'},
];
const RESPONSE_LINES = [[146, 112, 158], [157, 98, 164], [168, 106, 170], [179, 64, 176]];

function makeText(context, font, text, size, weight) {
    const desc = font.copy();
    desc.set_absolute_size(size * Pango.SCALE);
    desc.set_weight(weight);
    const layout = Pango.Layout.new(context);
    layout.set_font_description(desc);
    layout.set_text(text, -1);
    const [width] = layout.get_size();
    return {layout, width: width / Pango.SCALE, baseline: layout.get_baseline() / Pango.SCALE};
}

export function setupSceneStyle(scene, colors, provider, dark, font) {
    const palette = paletteRGB(provider);
    const c = {...colors, palette, dark,
        on: colors.onSurface, high: colors.surfaceContainerHighest, onVar: colors.onSurfaceVariant,
        outVar: colors.outlineVariant, sec: colors.secondaryContainer, onSec: colors.onSecondaryContainer,
        comet: mix(palette[2], WHITE, 0.65), hair: !dark && provider.id === 'chatgpt' ? 0.22 : 0,
        desk: mix(colors.surfaceContainerHighest, colors.onSurfaceVariant, 0.14),
        photo: scene === 'pointer' ? mix(colors.surface, colors.surfaceContainerHighest, 0.5)
            : mix(colors.surfaceContainerHighest, colors.onSurfaceVariant, 0.18),
        scrim: dark ? 0.45 : 0.32, sh1: dark ? 0.26 : 0.06, sh2: dark ? 0.32 : 0.08};
    if (scene !== 'try') {
        const context = PangoCairo.FontMap.get_default().create_context();
        context.set_round_glyph_positions(false);
        const text = (value, size = 10, weight = Pango.Weight.NORMAL) => makeText(context, font, value, size, weight);
        const hint = `Point and select to ask ${provider.name}`;
        c.hint = text(hint);
        c.pillWidth = Math.max(Math.round(26 + 5.05 * hint.length), Math.ceil(c.hint.width + 26));
        if (scene === 'pointer') {
            c.ask = text(`Ask ${provider.name}`);
            c.name = text(provider.name, 10, Pango.Weight.MEDIUM);
            c.question = text('What is this?', 9.5);
            c.bubbleWidth = Math.max(84, Math.ceil(c.question.width + 12));
            c.chips = CHIPS.map(chip => {
                const label = text(chip.text, 9.5, Pango.Weight.MEDIUM);
                return {...chip, label, width: Math.max(chip.width, Math.ceil(label.width + 32))};
            });
        }
    }
    return c;
}

function label(cr, text, x, y, rgb, end = false) {
    ink(cr, rgb);
    cr.moveTo(end ? x - text.width : x, y - text.baseline);
    PangoCairo.show_layout(cr, text.layout);
    cr.newPath();
}

function hintPill(cr, c, x, y, alpha, point) {
    group(cr, alpha, () => {
        cr.translate(x, y);
        const w = c.pillWidth;
        fillRect(cr, -1, -0.5, w + 2, 28.5, 14, BLACK, c.sh2);
        fillRect(cr, 0, 0, w, 26, 13, c.high);
        if (point)
            strokeRect(cr, 0, 0, w, 26, 13, 3.4, () => cr.setSource(sparkleGradient(c.palette, 0, 0, w, 26, 0.35)));
        else if (c.hair)
            strokeRect(cr, 0, 0, w, 26, 13, 1.6, () => ink(cr, BLACK, c.hair));
        strokeRect(cr, 0, 0, w, 26, 13, 1.2, () => cr.setSource(sparkleGradient(c.palette, 0, 0, w, 26)));
        label(cr, c.hint, 13, 16.6, c.on);
    });
}

function pointPhoto(cr, c) {
    fillRect(cr, 40, 44, 124, 84, 10, c.photo);
    fillCircle(cr, 138, 66, 7, c.onVar, 0.55);
    fillPath(cr, POINT_BACK_HILLS, c.onVar, 0.3);
    fillPath(cr, POINT_FRONT_HILLS, c.onVar, 0.6);
}

function pointPrompt(cr, c, f, alpha, scale) {
    group(cr, alpha, () => {
        cr.translate(156, 70);
        cr.scale(scale, scale);
        cr.translate(-156, -70);
        fillRect(cr, 154, 69.5, 180, 64, 16, BLACK, c.sh1);
        fillRect(cr, 155, 70, 178, 62.5, 15, BLACK, c.sh2);
        outlinedRect(cr, 156, 70, 176, 60, 14, c.high, c.outVar);
        outlinedRect(cr, 163, 77, 28, 28, 6, c.photo, c.outVar);
        fillCircle(cr, 184, 83.5, 2.2, c.onVar, 0.55);
        fillPath(cr, PROMPT_HILLS, c.onVar, 0.6);
        cr.save();
        cr.setDash([3, 3], 0);
        strokeRect(cr, 196, 77, 28, 28, 6, 1, () => ink(cr, c.onVar, 0.6));
        cr.restore();
        strokePath(cr, PROMPT_PLUS, 1.3, c.onVar, false);
        strokePath(cr, PROMPT_EXPAND, 1.3, c.onVar);
        strokePath(cr, PROMPT_CLOSE, 1.3, c.onVar, false);
        fillRect(cr, 166, 113.5, 0.9, 11, 0, c.on, Math.floor(f / 15) % 2 ? 0 : 1);
        label(cr, c.ask, 170, 122.5, c.onVar);
        cr.appendPath(PROMPT_SEND);
        ink(cr, c.on);
        cr.fillPreserve();
        cr.setLineWidth(0.8);
        cr.setLineJoin(Cairo.LineJoin.ROUND);
        cr.stroke();
    });
}

function pointChips(cr, c, f, out) {
    for (const [i, chip] of c.chips.entries()) {
        const {y, width, cx, start} = chip;
        group(cr, round(progress(f, start, start + 5) * out), () => {
            const tap = i === 0 ? progress(f, 118, 121) : 0;
            const fill = tap ? mix(c.surface, c.primary, tap) : c.surface;
            const textInk = tap ? mix(c.on, c.onPrimary, tap) : c.on;
            const scale = round(0.25 + 0.75 * standard(progress(f, start, start + 10)));
            cr.translate(cx, y + 10);
            cr.scale(scale, scale);
            cr.translate(-cx, -y - 10);
            outlinedRect(cr, 156, y, width, 20, 10, fill, c.outVar);
            cr.save();
            cr.translate(0, y - 136);
            strokePath(cr, CHIP_ARROW, 1.2, textInk);
            cr.restore();
            label(cr, chip.label, 178, y + 13.3, textInk);
        });
    }
}

function pointWindow(cr, c, f) {
    const P = (a, b) => progress(f, a, b);
    group(cr, round(P(130, 140)), () => {
        cr.translate(0, round(36 * (1 - depart(P(130, 152)))));
        fillRect(cr, 186, 57, 152, 180, 13, BLACK, c.sh1);
        fillRect(cr, 187, 57.5, 150, 178, 12, BLACK, c.sh2);
        outlinedRect(cr, 188, 58, 148, 176, 11, c.surface, c.outVar);
        sparkle(cr, 201, 72.5, 0, 0.75, c.palette);
        label(cr, c.name, 210, 76, c.on);
        group(cr, round(P(146, 152)), () => {
            const scale = round(0.8 + 0.2 * standard(P(146, 154)));
            cr.translate(326, 132);
            cr.scale(scale, scale);
            cr.translate(-326, -132);
            fillRect(cr, 326 - c.bubbleWidth, 86, c.bubbleWidth, 46, 10, c.sec);
            fillRect(cr, 290, 91, 30, 20, 5, c.photo);
            fillPath(cr, BUBBLE_HILLS, c.onVar, 0.6);
            label(cr, c.question, 320, 125, c.onSec, true);
        });
        sparkle(cr, 200, 151, round(180 * standard(P(152, 190))), round(0.8 * back(P(152, 162))), c.palette);
        for (const [y, width, start] of RESPONSE_LINES) {
            const w = round(width * standard(P(start, start + 14)));
            if (!w)
                continue;
            const fade = P(start + 12, start + 22);
            const alpha = round(1 - fade);
            if (alpha) {
                roundedRect(cr, 212, y, w, 5, 2.5);
                cr.setSource(sparkleGradient(c.palette, 212, y, w, 5, alpha));
                cr.fill();
            }
            fillRect(cr, 212, y, w, 5, 2.5, c.onVar, round(0.5 * fade));
        }
    });
}

// Point A, in SVG child order.
function pointerScene(cr, f, c) {
    const P = (a, b) => progress(f, a, b);
    group(cr, round(P(0, 6) * (1 - P(206, 216))), () => {
        const out = 1 - P(126, 136), sel = P(62, 65), lit = 1 - P(64, 74);
        const t1 = travel(P(18, 44)), t2 = travel(P(98, 114)), t3 = standard(P(128, 148));
        const x = quadratic(290, 236, 146, t1) + 68 * t2 - 48 * t3;
        const y = quadratic(150, 84, 62, t1) + 86 * t2 + 22 * t3;
        const dip = (a, b) => f < (a + b) / 2 ? P(a, (a + b) / 2) : 1 - P((a + b) / 2, b);
        const cs = 1.2 * (1 - 0.13 * Math.max(dip(60, 66), dip(116, 122)));
        const sx = round(x + 15 * cs), sy = round(y - 2 * cs);
        const a = f * TAU / 110;
        const ringPoints = endpoints(102, 86, 80, 56, a);
        const edgePoints = endpoints(174, 108, 190, 120, a * 0.6 + 1);

        fillRect(cr, 20, 16, 308, 220, 12, c.desk);
        for (const dot of [34, 42, 50])
            fillCircle(cr, dot, 29, 2.2, c.onVar, 0.4);
        pointPhoto(cr, c);
        for (const [row, width] of POINT_ROWS)
            fillRect(cr, 184, row, width, 6, 3, c.onVar, 0.25);
        fillRect(cr, 40, 146, 124, 90, 10, c.high);
        fillRect(cr, 184, 146, 124, 90, 10, c.high);
        fillRect(cr, 0, 0, WIDTH, HEIGHT, 0, BLACK, round(c.scrim * P(8, 14) * lit * out));
        const cut = P(38, 46) * out;
        group(cr, round(cut), () => {
            fillRect(cr, 35, 39, 134, 94, 12, c.desk);
            pointPhoto(cr, c);
        });
        fillRect(cr, 35, 39, 134, 94, 12, c.palette[2], round(0.14 * cut));
        const breathe = 0.78 + 0.22 * Math.cos((f - 54) * TAU / 55);
        const halo = P(44, 58) * out * breathe * (0.7 + 0.3 * sel);
        const h1 = round(0.3 * halo), h2 = round(0.14 * halo);
        if (h1)
            strokeRect(cr, 37.5, 41.5, 129, 89, 9.5, 2.5, () => cr.setSource(paletteGradient(c.palette, ringPoints, h1)));
        if (h2)
            strokeRect(cr, 40, 44, 124, 84, 7, 2.5, () => cr.setSource(paletteGradient(c.palette, ringPoints, h2)));
        const reveal = draw(P(38, 54)), off = round(1 - reveal);
        const ring = P(38, 40) * out * (1 - 0.25 * sel);
        const glowAlpha = round(0.35 * ring), ringAlpha = round(ring), core = round(0.85 * ring);
        if (glowAlpha && off < 1)
            dashed(cr, POINT_RING, 4.5, 1, null, off, () => cr.setSource(paletteGradient(c.palette, ringPoints, glowAlpha)));
        if (ringAlpha && off < 1)
            dashed(cr, POINT_RING, 1.8, 1, null, off, () => cr.setSource(paletteGradient(c.palette, ringPoints, ringAlpha)));
        if (core && off < 1)
            dashed(cr, POINT_RING, 0.7, 1, null, off, () => ink(cr, c.comet, core));
        const crest = round(Math.sin(Math.PI * P(38, 56)) * out);
        if (crest)
            dashed(cr, POINT_RING, 3.2, 0.08, 2, round(0.08 - reveal), () => ink(cr, c.comet, crest));
        const pos = modulo((f - 54) / 80, 0.5);
        const tail = round(0.55 * P(54, 62) * out), comet = round(P(54, 62) * out);
        if (tail)
            dashed(cr, POINT_LAP, 3.4, 0.16, 0.34, round(-(pos - 0.11)), () => cr.setSource(paletteGradient(c.palette, ringPoints, tail)));
        if (comet)
            dashed(cr, POINT_LAP, 2.6, 0.06, 0.44, round(-pos), () => ink(cr, c.comet, comet));
        glow(cr, sx, sy, 44, c.palette[1],
            round(P(9, 21) * (0.85 + 0.15 * Math.cos((f - 21) * TAU / 60)) * (1 - P(60, 64))));
        const eb = standard(P(9, 29));
        burst(cr, sx, sy, round(6 + 32 * eb), 2, c.palette, round(f >= 9 ? 0.7 * (1 - eb) : 0));
        const edge = P(8, 10) * lit * out;
        edgeLight(cr, c, edgePoints, round(1 - draw(P(8, 28))), round(edge),
            round(0.5 * edge * (0.8 + 0.2 * Math.sin(f / 14))),
            round(0.1 * P(22, 34) * lit * out), round(0.26 * P(20, 32) * lit * out));

        hintPill(cr, c, round(Math.max(12, Math.min(x + 10, 336 - c.pillWidth))),
            round(Math.min(y + 16, 178) + 6 * (1 - standard(P(12, 24)))), round(P(12, 22) * (1 - P(60, 64))), true);
        pointPrompt(cr, c, f, round(P(64, 72) * out), round(0.9 + 0.1 * standard(P(64, 74))));
        pointChips(cr, c, f, out);
        pointWindow(cr, c, f);
        cursor(cr, round(x), round(y), round(cs));
        sparkle(cr, sx, sy, round(90 * (1 - standard(P(8, 22)))), round(back(P(8, 18)) * (1 - P(126, 134))));
    });
}

const WAYPOINTS = [[10, 96, 124], [14.5, 186, 114], [19, 104, 126], [23.5, 180, 112],
    [28, 110, 122], [32.5, 172, 114], [38, 134, 118]];
const WIGGLE_SEGMENTS = WAYPOINTS.slice(1).map(([end, x, y], i) => {
    const [start, x0, y0] = WAYPOINTS[i];
    return {start, end, x0, y0, x, y, bend: (y0 + y) / 2 + (i % 2 ? 7 : -7)};
});

function wigglePosition(f) {
    for (const {start, end, x0, y0, x, y, bend} of WIGGLE_SEGMENTS) {
        if (f <= end) {
            const t = wiggle(progress(f, start, end));
            return [quadratic(x0, (x0 + x) / 2, x, t), quadratic(y0, bend, y, t)];
        }
    }
    const d = drift(progress(f, 72, 100));
    return [134 - 38 * d, 118 - 44 * d];
}

function strokeTrail(cr, points, count, width, source) {
    cr.save();
    cr.moveTo(...points[0]);
    for (let i = 1; i < count; i++)
        cr.lineTo(...points[i]);
    source();
    cr.setLineWidth(width);
    cr.setLineCap(Cairo.LineCap.ROUND);
    cr.setLineJoin(Cairo.LineJoin.ROUND);
    cr.stroke();
    cr.restore();
}

// Wiggle A, in SVG child order.
function wiggleScene(cr, f, c) {
    const P = (a, b) => progress(f, a, b);
    group(cr, round(P(0, 6) * (1 - P(130, 140))), () => {
        const [x, y] = wigglePosition(f);
        const sx = round(x + 18), sy = round(y - 2.4);
        const points = endpoints(174, 108, 190, 120, f * TAU / 119);
        const dim = c.scrim * P(36, 48), cut = P(83, 92);
        fillRect(cr, 0, 0, WIDTH, HEIGHT, 0, BLACK, round(dim));
        fillRect(cr, 20, 20, 124, 86, 14, c.surface, round(cut));
        fillRect(cr, 24, 24, 116, 78, 10, c.photo);
        fillCircle(cr, 116, 44, 6.5, c.onVar, 0.55);
        fillPath(cr, WIGGLE_BACK_HILLS, c.onVar, 0.3);
        fillPath(cr, WIGGLE_FRONT_HILLS, c.onVar, 0.6);
        fillRect(cr, 24, 24, 116, 78, 10, BLACK, round(dim * (1 - cut)));
        fillRect(cr, 20, 20, 124, 86, 14, c.palette[2], round(0.14 * cut));
        fillRect(cr, 208, 110, 116, 82, 10, c.high);
        for (const [row, width] of WIGGLE_ROWS)
            fillRect(cr, 220, row, width, 6, 3, c.onVar, 0.25);
        fillRect(cr, 208, 110, 116, 82, 10, BLACK, round(dim));

        const halo = P(88, 102) * (0.8 + 0.2 * Math.cos((f - 99) * TAU / 55));
        const h1 = round(0.34 * halo), h2 = round(0.16 * halo);
        if (h1)
            strokeRect(cr, 22.5, 22.5, 119, 81, 11.5, 2.5, () => cr.setSource(paletteGradient(c.palette, points, h1)));
        if (h2)
            strokeRect(cr, 25, 25, 114, 76, 9, 2.5, () => cr.setSource(paletteGradient(c.palette, points, h2)));
        const reveal = draw(P(83, 99)), off = round(1 - reveal), ring = round(P(83, 85));
        if (ring && off < 1)
            dashed(cr, WIGGLE_RING, 2, 1, null, off, () => cr.setSource(paletteGradient(c.palette, points, ring)));
        const crest = round(Math.sin(Math.PI * P(83, 101)));
        if (crest)
            dashed(cr, WIGGLE_RING, 3.4, 0.08, 2, round(0.08 - reveal), () => ink(cr, c.comet, crest));
        glow(cr, sx, sy, 44, c.palette[1], round(P(34, 46) * (0.85 + 0.15 * Math.cos((f - 46) * TAU / 60))));
        const trail = f > 10 ? 1 - P(38, 46) : 0;
        const hair = round(c.hair * trail), tail = round(0.45 * trail), head = round(0.95 * trail);
        if (head) {
            const trailPoints = Array.from({length: 16}, (_, k) => wigglePosition(Math.max(10, f - k * 0.8)).map(round));
            if (hair)
                strokeTrail(cr, trailPoints, 16, 4.6, () => ink(cr, BLACK, hair));
            if (tail)
                strokeTrail(cr, trailPoints, 16, 2, () => cr.setSource(paletteGradient(c.palette, points, tail)));
            strokeTrail(cr, trailPoints, 8, 3.6, () => cr.setSource(paletteGradient(c.palette, points, head)));
        }
        const eb = standard(P(34, 54));
        burst(cr, sx, sy, round(6 + 32 * eb), 2, c.palette, round(f >= 34 ? 0.7 * (1 - eb) : 0));
        const er = draw(P(36, 62));
        edgeLight(cr, c, points, round(1 - er), round(P(36, 38)),
            round(0.5 * P(36, 38) * (0.8 + 0.2 * Math.sin(f / 14))), round(0.12 * P(56, 68)),
            round(0.3 * P(54, 66)), round(Math.sin(Math.PI * P(36, 64))), round(0.06 - er));
        hintPill(cr, c, round(Math.max(12, Math.min(x + 10, 336 - c.pillWidth))),
            round(y + 14 + 6 * (1 - standard(P(46, 60)))), round(P(46, 58)), false);
        cursor(cr, round(x), round(y));
        sparkle(cr, sx, sy, round(180 * (1 - standard(P(33, 50)))), round(back(P(33, 43))));
    });
}

export const SETUP_SCENES = {
    pointer: {frames: 216, rest: 94},
    wiggle: {frames: 140, rest: 118},
    try: {frames: null, rest: 0},
};

const HIT_MS = 1500;
const IDLE_MS = 1800;
const GHOST_BEAT_MS = 180;

export function tryDotTarget(detector, now, hitTime) {
    if (hitTime !== null && now - hitTime < HIT_MS)
        return detector.turns;
    const lastSample = detector.lastSampleTime;
    return lastSample !== null && now - lastSample < detector.strokeMs + 120 ? detector.chain : 0;
}

function ghostPosition(t, turns, halfSweep) {
    const left = 174 - halfSweep, right = 174 + halfSweep;
    if (t >= turns * GHOST_BEAT_MS) {
        const end = turns % 2 ? right : left;
        return [end + (left - end) * standard(progress(t, turns * GHOST_BEAT_MS, turns * GHOST_BEAT_MS + 600)), 96];
    }
    const beat = t / GHOST_BEAT_MS, i = Math.floor(beat), ease = wiggle(beat - i);
    const from = i % 2 ? right : left, to = i % 2 ? left : right;
    return [from + (to - from) * ease, 96 + (i % 2 ? 4 : -4) * Math.sin(Math.PI * ease)];
}

// Wiggle C. The setup card owns the detected chip.
function tryScene(cr, ms, c, {turns, stroke, pips, hitAge, idleAge}) {
    const a = ms / 1000 * TAU / 4;
    const points = endpoints(174, 108, 190, 120, a);
    const h = hitAge;
    glow(cr, 174, 98, 70, c.palette[1], round(clamp(h / 300) * (1 - progress(h, 1200, 1500))));

    const ghostAlpha = round(h < HIT_MS ? 0 : 0.55 * progress(idleAge, IDLE_MS, IDLE_MS + 500));
    if (ghostAlpha) {
        const end = turns * GHOST_BEAT_MS;
        const t = ms % (end + 1500);
        const halfSweep = (20 + 1.75 * stroke) / 2;
        cr.save();
        // Cairo sizes the opacity group from the clip. Leave space for the cursor rim and trail.
        cr.rectangle(174 - halfSweep - 4, 88, 2 * halfSweep + 24, 40);
        cr.clip();
        group(cr, ghostAlpha, () => {
            const trailAlpha = round(0.9 * (1 - progress(t, end + 120, end + 320)));
            if (trailAlpha && t > 0) {
                const trail = Array.from({length: 12}, (_, k) =>
                    ghostPosition(Math.max(0, t - k * 26), turns, halfSweep).map(round));
                strokeTrail(cr, trail, trail.length, 3, () => cr.setSource(paletteGradient(c.palette, points, trailAlpha)));
            }
            const [x, y] = ghostPosition(t, turns, halfSweep);
            cursor(cr, round(x), round(y));
        });
        cr.restore();
    }

    let lastFill = 0, fillGradient;
    for (let i = 0; i < turns; i++) {
        const v = clamp(pips[i]);
        const scale = round(1 + 0.4 * Math.sin(Math.PI * v));
        cr.save();
        cr.translate(174 + (i - (turns - 1) / 2) * 20, 156);
        cr.scale(scale, scale);
        cr.arc(0, 0, 5, 0, TAU);
        ink(cr, c.onVar, 0.5);
        cr.setLineWidth(1.5);
        cr.stroke();
        const fill = round(v);
        if (fill) {
            if (fill !== lastFill) {
                fillGradient = sparkleGradient(c.palette, -5.75, -5.75, 11.5, 11.5, fill);
                lastFill = fill;
            }
            cr.arc(0, 0, 5.75, 0, TAU);
            cr.setSource(fillGradient);
            cr.fill();
        }
        const hair = round(c.hair * v);
        if (hair) {
            cr.arc(0, 0, 5.75, 0, TAU);
            ink(cr, BLACK, hair);
            cr.setLineWidth(1);
            cr.stroke();
        }
        cr.restore();
    }

    const eb = standard(clamp(h / 600)), bl = bloom(clamp(h / 500));
    burst(cr, 174, 98, round(10 + 54 * eb), 2.5, c.palette, round(h < 600 ? 0.6 * (1 - eb) : 0));
    sparkle(cr, 174, 98, round(180 * bl), round(2.6 * bl * (1 - progress(h, 1250, 1500))), c.palette, c.surface);
    const edge = clamp(h / 300) * (1 - progress(h, 1100, 1500));
    const outer = round(0.8 * edge), inner = round(0.28 * edge);
    if (inner)
        strokeRect(cr, 4.5, 4.5, 339, 207, 12, 3, () => cr.setSource(paletteGradient(c.palette, points, inner)));
    if (outer)
        strokeRect(cr, 1.5, 1.5, 345, 213, 14.5, 3, () => cr.setSource(paletteGradient(c.palette, points, outer)));
}

// No actor or clock state: the same frame can also be painted to an image surface.
export function drawSetupScene(cr, scene, frame, colors, live) {
    cr.save();
    cr.newPath();
    cr.appendPath(BANNER_CLIP);
    cr.clip();
    ink(cr, colors.surface);
    cr.paint();
    if (scene === 'pointer')
        pointerScene(cr, frame, colors);
    else if (scene === 'wiggle')
        wiggleScene(cr, frame, colors);
    else
        tryScene(cr, frame, colors, live);
    cr.restore();
}

const EMPTY_PIPS = [0, 0, 0, 0, 0, 0];

export const SetupIllustration = GObject.registerClass(
class SetupIllustration extends St.Widget {
    _init(scene, width, provider = ASSISTANTS[0], card = null) {
        super._init({style_class: 'andromeda-magic-setup-banner', width, height: width * 216 / 348,
            layout_manager: new Clutter.BinLayout(), reactive: true, track_hover: true});
        this.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._scene = scene;
        this._provider = provider;
        this._card = card;
        this._frame = 0;
        this._hitTime = null;
        this._tryFrame = {pips: [...EMPTY_PIPS], turns: 4, stroke: 32, hitAge: Infinity, idleAge: 0};
        this._area = new St.DrawingArea({x_expand: true, y_expand: true});
        this._area.add_accessible_state(Atk.StateType.HORIZONTAL);
        this.add_child(this._area);
        this._area.connect('repaint', () => {
            const start = GLib.get_monotonic_time();
            const cr = this._area.get_context();
            try {
                const [w, h] = this._area.get_surface_size();
                cr.scale(w / WIDTH, h / HEIGHT);
                this._colors ??= setupColors(this);
                const dark = this._card?.has_style_class_name('andromeda-magic-setup-dark') ?? false;
                if (this._look?.dark !== dark)
                    this._look = setupSceneStyle(this._scene, this._colors, this._provider, dark, this.get_theme_node().get_font());
                const live = this._scene === 'try' && !St.Settings.get().enable_animations ? {
                    turns: this._tryFrame.turns, stroke: this._tryFrame.stroke,
                    pips: EMPTY_PIPS, hitAge: Infinity, idleAge: Infinity,
                } : this._tryFrame;
                drawSetupScene(cr, this._scene, this._frame, this._look, live);
            } finally {
                cr.$dispose();
                this.lastPaintUs = GLib.get_monotonic_time() - start;
                this.maxPaintUs = Math.max(this.maxPaintUs ?? 0, this.lastPaintUs);
                this.paintCount = (this.paintCount ?? 0) + 1;
            }
            if (!this._animationReady && !this._animationPaint && !this._animationIdle) {
                // Repaint also runs during allocation. Wait for the still to be visible.
                this._animationPaint = global.stage.connect('after-paint', () => {
                    if (!this.mapped || this.get_paint_opacity() === 0)
                        return;
                    global.stage.disconnect(this._animationPaint);
                    this._animationPaint = 0;
                    this._animationIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                        this._animationIdle = 0;
                        if (!this._animationReady) {
                            this._animationReady = true;
                            this._syncAnimation();
                        }
                        return GLib.SOURCE_REMOVE;
                    });
                });
            }
        });
        this._play = new St.Button({style_class: 'andromeda-magic-setup-play', can_focus: true,
            x_align: Clutter.ActorAlign.END, y_align: Clutter.ActorAlign.END,
            child: new St.Icon({icon_size: 20})});
        this._play.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._play.child.add_accessible_state(Atk.StateType.HORIZONTAL);
        this.add_child(this._play);
        this._play.connect('clicked', () => {
            this._paused = !this._paused;
            this._syncAnimation();
        });
        this.connect('notify::hover', () => this._syncControl());
        this._play.connect('key-focus-in', () => this._syncControl());
        this._play.connect('key-focus-out', () => this._syncControl());
        const {frames} = SETUP_SCENES[scene];
        this._timeline = new Clutter.Timeline({actor: this, duration: frames === null ? 1000 : frames * 1000 / 30,
            repeat_count: -1});
        this._frameSignal = this._timeline.connect('new-frame', timeline => {
            const dt = timeline.get_delta();
            if (frames === null) {
                this._frame += dt;
                this._advanceTryFrame(dt);
            } else {
                this._frame = (this._frame + animationElapsed(dt) * 30 / 1000) % frames;
            }
            this._area.queue_repaint();
        });
        St.Settings.get().connectObject('notify::enable-animations', () => this._syncAnimation(), this);
        // The drawing area's own style change repaints with the new colors.
        this.connect('style-changed', () => this._colors = this._look = null);
        // A timeline started before its actor reaches a stage has no frame clock (Clutter warns).
        this.connect('notify::mapped', () => {
            if (this.mapped && !this._timeline.is_playing())
                this._syncAnimation();
        });
        this.connect('destroy', () => {
            this._destroyed = true;
            this.stop();
            this._timeline.disconnect(this._frameSignal);
            St.Settings.get().disconnectObject(this);
            if (this._animationPaint)
                global.stage.disconnect(this._animationPaint);
            if (this._animationIdle)
                GLib.source_remove(this._animationIdle);
            if (this._chipTimeout)
                GLib.source_remove(this._chipTimeout);
            this._animationPaint = this._animationIdle = this._chipTimeout = 0;
            this._timeline = null;
            this._card = this._detector = null;
        });
        this._syncAnimation();
    }

    setProvider(provider) {
        if (this._destroyed)
            return;
        this._provider = provider;
        this._look = null;
        this._area.queue_repaint();
    }

    setDetector(detector) {
        if (this._detector !== detector) {
            this._detector = detector;
            this._tryStart = GLib.get_monotonic_time() / 1000;
            this._hitTime = null;
            this._tryFrame.pips.fill(0);
            const lastSample = detector.lastSampleTime;
            this._tryFrame.idleAge = lastSample === null ? IDLE_MS : this._tryStart - lastSample;
            this._tryFrame.hitAge = Infinity;
        }
        this._tryFrame.turns = detector.turns;
        this._tryFrame.stroke = detector.mouseStroke;
        this._area.queue_repaint();
    }

    _advanceTryFrame(dt) {
        if (!this._detector)
            return;
        const now = GLib.get_monotonic_time() / 1000;
        const target = tryDotTarget(this._detector, now, this._hitTime);
        const frame = this._tryFrame;
        frame.turns = this._detector.turns;
        frame.stroke = this._detector.mouseStroke;
        frame.hitAge = this._hitTime === null ? Infinity : now - this._hitTime;
        const lastSample = this._detector.lastSampleTime;
        frame.idleAge = lastSample === null ? now - this._tryStart + IDLE_MS : now - lastSample;
        const step = Math.min(1, dt / 70);
        for (let i = 0; i < frame.pips.length; i++)
            frame.pips[i] += ((i < target ? 1 : 0) - frame.pips[i]) * step;
    }

    _syncControl() {
        if (this._destroyed)
            return;
        const visible = St.Settings.get().enable_animations && (this.hover || this._play.has_key_focus());
        this._play.opacity = visible ? 255 : 0;
        this._play.reactive = visible;
    }

    _syncAnimation() {
        const enabled = St.Settings.get().enable_animations;
        this._play.visible = enabled;
        this._play.can_focus = enabled;
        this._play.accessible_name = this._paused ? 'Play animation' : 'Pause animation';
        this._play.child.icon_name = this._paused ? 'media-playback-start-symbolic' : 'media-playback-pause-symbolic';
        this._syncControl();
        if (enabled && !this._paused && !this._stopped) {
            if (this.mapped && this._animationReady)
                this._timeline.start();
        } else if (enabled && this._paused && !this._stopped)
            this._timeline.pause();
        else
            this._timeline.stop();
        if (!enabled) {
            this._frame = SETUP_SCENES[this._scene].rest;
            this._tryFrame.pips.fill(0);
        }
        this._area.queue_repaint();
    }

    drawFrame(frame) {
        this._animationReady = true;
        this._timeline.stop();
        this._frame = St.Settings.get().enable_animations ? frame : SETUP_SCENES[this._scene].rest;
        this._area.queue_repaint();
    }

    showDetected() {
        this._hitTime = GLib.get_monotonic_time() / 1000;
        if (this._tryFrame.idleAge > IDLE_MS) {
            this._tryFrame.idleAge = 0;
            this._area.queue_repaint();
        }
        if (this._chipTimeout)
            GLib.source_remove(this._chipTimeout);
        if (!this._chip) {
            this._chip = new St.Bin({
                style_class: 'andromeda-magic-setup-detected', style: 'margin-top: 12px;',
                x_expand: true, y_expand: true, x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.START, child: new St.Label({text: '✓ Wiggling detected',
                    y_align: Clutter.ActorAlign.CENTER})});
            this._chip.add_accessible_state(Atk.StateType.HORIZONTAL);
            this._chip.child.add_accessible_state(Atk.StateType.HORIZONTAL);
            this.add_child(this._chip);
        }
        this._chip.show();
        this._chipTimeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, HIT_MS, () => {
            this._chipTimeout = 0;
            this._chip.hide();
            return GLib.SOURCE_REMOVE;
        });
    }

    stop() {
        this._stopped = true;
        this._timeline?.stop();
    }
});
