import Cairo from 'cairo';

import {QR_SIZE, qrModule} from './kdeConnectQr.js';

export const SIZE = 290;
export const DURATIONS = {welcome: 12000, glint: 5000, quickShare: 4200, webSuggestions: 4000};

const TAU = Math.PI * 2;
const progress = (t, start, end) => Math.max(0, Math.min(1, (t - start) / (end - start)));
const ease = p => p * p * (3 - 2 * p);
const slide = (t, start, end) => ease(progress(t, start, end));
const mix = (a, b, p) => a + (b - a) * p;
const rgb = hex => [hex >> 16, (hex >> 8) & 255, hex & 255].map(channel => channel / 255);
const color = (cr, ink, alpha = 1) => cr.setSourceRGBA(...ink, alpha);

const LIGHT = {background: rgb(0xe9e9ec), surface: rgb(0xf7f7f8), edge: rgb(0xcccbd2),
    ink: rgb(0x1b1b1f), muted: rgb(0x55555c), green: rgb(0x237b45)};
const DARK = {background: rgb(0x2c2c31), surface: rgb(0x1e1e22), edge: rgb(0x55555e),
    ink: rgb(0xe5e5ea), muted: rgb(0xb0b0b8), green: rgb(0x8adba4)};
const ACCENT = rgb(0x3584e4);
const WHITE = rgb(0xffffff);
const BLACK = rgb(0x000000);

function roundedRect(cr, x, y, w, h, r) {
    cr.newSubPath();
    cr.arc(x + w - r, y + r, r, -Math.PI / 2, 0);
    cr.arc(x + w - r, y + h - r, r, 0, Math.PI / 2);
    cr.arc(x + r, y + h - r, r, Math.PI / 2, Math.PI);
    cr.arc(x + r, y + r, r, Math.PI, Math.PI * 1.5);
    cr.closePath();
}

function box(cr, x, y, w, h, r, ink, alpha = 1) {
    roundedRect(cr, x, y, w, h, r);
    color(cr, ink, alpha);
    cr.fill();
}

function dot(cr, x, y, r, ink, alpha = 1) {
    cr.arc(x, y, r, 0, TAU);
    color(cr, ink, alpha);
    cr.fill();
}

function line(cr, points, width, ink, alpha = 1) {
    cr.moveTo(...points[0]);
    for (const point of points.slice(1))
        cr.lineTo(...point);
    cr.setLineWidth(width);
    color(cr, ink, alpha);
    cr.stroke();
}

function text(cr, value, x, y, size, ink, alpha = 1) {
    cr.setFontSize(size);
    cr.moveTo(x, y);
    color(cr, ink, alpha);
    cr.showText(value);
    cr.newPath();
}

function scene(cr, width, height, state, draw) {
    const scale = Math.min(width, height) / SIZE;
    if (scale <= 0)
        return;
    const palette = {...(state.dark ? DARK : LIGHT), accent: state.accent ?? ACCENT, onAccent: state.onAccent ?? WHITE};
    cr.save();
    cr.translate(Math.round((width - SIZE * scale) / 2), Math.round((height - SIZE * scale) / 2));
    cr.scale(scale, scale);
    cr.setLineCap(Cairo.LineCap.ROUND);
    cr.setLineJoin(Cairo.LineJoin.ROUND);
    roundedRect(cr, 0, 0, SIZE, SIZE, 24);
    cr.clip();
    color(cr, palette.background);
    cr.paint();
    draw(palette, scale);
    cr.restore();
}

export function welcome(cr, width, height, t, state = {}) {
    scene(cr, width, height, state, c => {
        cr.translate(145, 145);
        const phase = (t ?? 0) * TAU / 12;
        const glow = new Cairo.RadialGradient(0, 0, 0, 0, 0, 91);
        glow.addColorStopRGBA(0, ...c.accent, 0.48);
        glow.addColorStopRGBA(0.35, ...c.accent, 0.2);
        glow.addColorStopRGBA(1, ...c.accent, 0);
        cr.setSource(glow);
        cr.paint();
        for (let i = 0; i < 3; i++) {
            cr.save();
            cr.rotate(i * Math.PI / 3 + phase * (i === 1 ? -1 : 1));
            cr.scale(1, 0.42 + i * 0.12);
            const radius = 75 + i * 15;
            cr.arc(0, 0, radius, 0, TAU);
            cr.setDash([4, 6], i * 3);
            cr.setLineWidth(2);
            color(cr, c.accent, 0.42 + i * 0.12);
            cr.stroke();
            const star = i * 2 + phase;
            dot(cr, radius * Math.cos(star), radius * Math.sin(star), 4, c.accent);
            cr.restore();
        }
        dot(cr, 0, 0, 5, c.accent);
        dot(cr, 0, 0, 2, c.onAccent);
    });
}

function photo(cr, x, y, w, h, c) {
    box(cr, x, y, w, h, 5, c.surface);
    box(cr, x + 3, y + 3, w - 6, h - 6, 3, c.accent, 0.23);
    dot(cr, Math.round(x + 0.72 * w), Math.round(y + 0.28 * h), 3, c.accent, 0.68);
    cr.moveTo(x + 5, y + h - 6);
    cr.lineTo(Math.round(x + 0.38 * w), Math.round(y + 0.39 * h));
    cr.lineTo(Math.round(x + 0.58 * w), Math.round(y + 0.66 * h));
    cr.lineTo(Math.round(x + 0.72 * w), Math.round(y + 0.53 * h));
    cr.lineTo(x + w - 5, y + h - 6);
    cr.closePath();
    color(cr, c.accent, 0.72);
    cr.fill();
}

function pointer(cr, x, y, c) {
    cr.save();
    cr.translate(Math.round(x), Math.round(y));
    cr.moveTo(0, 0);
    cr.lineTo(0, 17);
    cr.lineTo(4, 13);
    cr.lineTo(8, 20);
    cr.lineTo(11, 18);
    cr.lineTo(7, 11);
    cr.lineTo(13, 11);
    cr.closePath();
    color(cr, c.ink);
    cr.fillPreserve();
    color(cr, c.surface);
    cr.setLineWidth(1.5);
    cr.stroke();
    cr.restore();
}

function ring(cr, x, y, p, c) {
    if (!p)
        return;
    const r = Math.round(mix(11, 25, p));
    cr.arc(x, y, r, 0, TAU);
    color(cr, c.accent, 0.18 * p);
    cr.fillPreserve();
    color(cr, c.accent, p);
    cr.setLineWidth(2);
    cr.stroke();
    const sx = x + r - 4, sy = y - r + 3;
    cr.moveTo(sx, sy - 8);
    cr.curveTo(sx + 1, sy - 2, sx + 2, sy - 1, sx + 8, sy);
    cr.curveTo(sx + 2, sy + 1, sx + 1, sy + 2, sx, sy + 8);
    cr.curveTo(sx - 1, sy + 2, sx - 2, sy + 1, sx - 8, sy);
    cr.curveTo(sx - 2, sy - 1, sx - 1, sy - 2, sx, sy - 8);
    cr.closePath();
    color(cr, c.accent, p);
    cr.fill();
}

function glintChips(cr, t, c) {
    let x = 47;
    for (const [i, [label, w]] of [['Explain', 64], ['Translate', 70], ['Ask', 46]].entries()) {
        const p = slide(t, 2.13 + i * 0.09, 2.55 + i * 0.09);
        const y = Math.round(mix(223, 204, p));
        const tapped = i === 0 && t >= 3.45;
        box(cr, x, y, w, 28, 14, tapped ? c.accent : c.surface, p);
        text(cr, label, x + 12, y + 18, 12, tapped ? c.onAccent : c.ink, p);
        x += w + 8;
    }
}

export function glint(cr, width, height, t, state = {}) {
    scene(cr, width, height, state, c => {
        const tip = state.point;
        const time = tip || t === null ? 3 : t;
        const alpha = slide(time, 0, 0.3) * (1 - slide(time, 4.15, 4.85));
        cr.pushGroup();
        box(cr, 26, 74, 238, 117, 13, c.edge);
        box(cr, 28, 76, 234, 113, 11, c.surface);
        box(cr, 37, 85, 216, 17, 7, c.background);
        for (const x of [45, 52, 59])
            dot(cr, x, 93, 2, c.muted, 0.6);
        for (const [x, y, w] of [[48, 117, 89], [48, 130, 65], [48, 143, 67], [48, 157, 112], [48, 169, 82]])
            box(cr, x, y, w, 4, 2, c.edge);
        photo(cr, 176, 111, 72, 67, c);
        const show = slide(time, 1.8, 2.15);
        box(cr, 122, 135, 45, 17, 4, c.accent, 0.28 * show);
        text(cr, 'Saturn', 126, 147, 11, c.ink);
        glintChips(cr, time, c);

        const enter = slide(time, 0.25, 1.02);
        const wiggle = progress(time, 1.02, 1.7);
        const tap = slide(time, 2.95, 3.45);
        const x = mix(279, 145, enter) + 12 * Math.sin(wiggle * Math.PI * 5);
        const y = mix(225, 145, enter) + 3 * Math.sin(wiggle * TAU);
        ring(cr, tip?.[0] ?? 145, tip?.[1] ?? 145, slide(time, 1.68, 2.05), c);
        if (!tip && t !== null && time >= 0.25)
            pointer(cr, mix(x, 75, tap), mix(y, 215, tap), c);
        cr.popGroupToSource();
        cr.paintWithAlpha(alpha);
    });
}

function laptop(cr, x, y, w, h, c) {
    box(cr, x, y, w, h, 8, c.ink);
    box(cr, x + 5, y + 5, w - 10, h - 10, 4, c.surface);
    box(cr, x - 9, y + h - 5, w + 18, 9, 4, c.muted);
    box(cr, x + Math.round(w / 2) - 12, y + h - 4, 24, 3, 1, c.edge);
}

export function quickShare(cr, width, height, t, state = {}) {
    scene(cr, width, height, state, c => {
        const time = t ?? 3.5;
        const travel = slide(time, 0.95, 2.35);
        for (const start of [0.05, 0.42]) {
            const p = progress(time, start, start + 1.5);
            cr.arc(230, 149, Math.round(mix(23, 51, p)), 0, TAU);
            color(cr, c.accent, 0.55 * Math.sin(Math.PI * p));
            cr.setLineWidth(2);
            cr.stroke();
        }
        laptop(cr, 35, 104, 136, 86, c);
        box(cr, 206, 101, 48, 96, 10, c.ink);
        box(cr, 210, 106, 40, 86, 7, c.surface);
        box(cr, 223, 110, 14, 3, 1, c.edge);

        const w = Math.round(mix(32, 56, travel)), h = Math.round(mix(28, 40, travel));
        const x = Math.round(mix(230, 103, travel) - w / 2);
        const y = Math.round(mix(149, 147, travel) - 68 * Math.sin(Math.PI * travel) - h / 2);
        const fade = 1 - slide(time, 3.72, 4.12);
        cr.save();
        if (travel === 1) {
            cr.rectangle(40, 109, 126, 75);
            cr.clip();
        }
        cr.pushGroup();
        box(cr, x - 1, y - 1, w + 2, h + 2, 6, c.edge);
        photo(cr, x, y, w, h, c);
        const received = slide(time, 2.48, 3.0);
        if (received > 0) {
            const cy = Math.round(mix(198, 171, received));
            box(cr, 65, cy - 9, 76, 18, 9, c.background);
            dot(cr, 76, cy, 6, c.green);
            line(cr, [[73, cy], [75, cy + 2], [79, cy - 2]], 1.3, c.surface);
            text(cr, 'Received', 86, cy + 4, 10, c.ink);
        }
        cr.popGroupToSource();
        cr.paintWithAlpha(fade);
        cr.restore();
    });
}

function phoneLink(cr, width, height, _t, state = {}) {
    scene(cr, width, height, state, (c, scale) => {
        cr.setDash([3, 5], 0);
        line(cr, [[145, 188], [145, 218]], 2, c.accent);
        cr.setDash([], 0);
        laptop(cr, 108, 218, 74, 45, c);
        box(cr, 124, 233, 42, 12, 6, c.accent, 0.27);
        box(cr, 63, 24, 164, 164, 16, WHITE);
        const physical = (state.pixelScale ?? 1) * scale;
        const raster = (state.rasterScale ?? 1) * scale;
        const max = Math.floor(4.1 * physical);
        // Prefer a whole number of pixels in both the Cairo backing surface and the output.
        let pixels = max;
        while (pixels > 1 && Math.abs(pixels * raster / physical - Math.round(pixels * raster / physical)) > 0.001)
            pixels--;
        if (pixels === 1)
            pixels = Math.max(1, max);
        const unit = pixels / physical;
        const extent = (QR_SIZE + 8) * unit;
        const x = Math.round((145 - extent / 2) * raster) / raster;
        const y = Math.round((106 - extent / 2) * raster) / raster;
        cr.setAntialias(Cairo.Antialias.NONE);
        for (let row = 0; row < QR_SIZE; row++) {
            for (let col = 0; col < QR_SIZE; col++) {
                if (qrModule(col, row))
                    cr.rectangle(x + (col + 4) * unit, y + (row + 4) * unit, unit, unit);
            }
        }
        color(cr, BLACK);
        cr.fill();
    });
}

function searchIcon(cr, x, y, c, alpha = 1) {
    cr.arc(x, y, 4, 0, TAU);
    cr.setLineWidth(1.4);
    color(cr, c.muted, alpha);
    cr.stroke();
    line(cr, [[x + 3, y + 3], [x + 6, y + 6]], 1.4, c.muted, alpha);
}

export function webSuggestions(cr, width, height, t, state = {}) {
    scene(cr, width, height, state, c => {
        const time = t ?? 3;
        const word = 'weather'.slice(0, Math.floor(progress(time, 0.25, 1.55) * 7));
        const alpha = 1 - slide(time, 3.35, 3.95);
        box(cr, 31, 66, 228, 42, 21, c.edge);
        box(cr, 32, 67, 226, 40, 20, c.surface);
        searchIcon(cr, 54, 85, c);
        text(cr, word, 72, 93, 16, c.ink, alpha);
        if (t !== null && time < 1.55) {
            const x = Math.round(73 + cr.textExtents(word).xAdvance);
            line(cr, [[x, 80], [x, 96]], 1.5, c.accent, 0.85);
        }
        const rows = ['weather today', 'weather tomorrow', 'weather radar'];
        box(cr, 32, 115, 226, 105, 16, c.surface, slide(time, 1.5, 1.85) * alpha);
        for (const [i, row] of rows.entries()) {
            const opacity = slide(time, 1.6 + i * 0.19, 2.0 + i * 0.19) * alpha;
            searchIcon(cr, 54, 131 + i * 32, c, opacity);
            text(cr, row, 72, 138 + i * 32, 13, c.ink, opacity);
        }
    });
}

export const ILLUSTRATIONS = {welcome, glint, quickShare, phone: phoneLink, webSuggestions};
