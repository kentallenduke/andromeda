// Setup illustrations in the style of Googlebook's own setup wizard: a rounded tile, a few big flat
// shapes in two or three tones, thick bars for text, no literal UI. Each scene is a pure Cairo function
// of (cr, width, height, t, state), the contract of andromeda/setup/illustrations.js, at its 290 x 290
// size. Every scene is a cycle: its last frame is its first, so it runs without a visible restart.
import Cairo from 'cairo';

import {cubicBezier} from '../lib/easing.js';
import {QR_SIZE, qrModule} from './kdeConnectQr.js';

export const SIZE = 290;
export const DURATIONS = {welcome: 12000, glint: 6000, quickShare: 6000, phone: 6000, webSuggestions: 6000, dictation: 6000};

const TAU = Math.PI * 2;
const clamp = v => Math.max(0, Math.min(1, v));
const seg = (t, a, b) => clamp((t - a) / (b - a));
const mix = (a, b, p) => a + (b - a) * p;
const bezier = (x1, y1, x2, y2) => {
    const f = cubicBezier(x1, y1, x2, y2);
    return p => f(clamp(p));
};
const decel = bezier(0.05, 0.7, 0.1, 1);
const inOut = bezier(0.45, 0, 0.15, 1);
const accel = bezier(0.4, 0, 1, 1);
// A damped spring from 0 to 1: one soft overshoot, then it settles.
const spring = p => {
    p = clamp(p);
    return p >= 1 ? 1 : 1 - Math.exp(-7 * p) * Math.cos(9 * p);
};
// A knock that rings out, x seconds after it happened: up to 1, a smaller dip back, then still.
const bump = x => x <= 0 ? 0 : 1.9 * Math.exp(-5 * x) * Math.sin(10 * x);
const hex = h => [(h >> 16) / 255, ((h >> 8) & 255) / 255, (h & 255) / 255];
const WHITE = [1, 1, 1];

function hsl(h, s, l) {
    const f = n => {
        const k = (n + h / 30) % 12;
        return l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    };
    return [f(0), f(8), f(4)];
}

// Tones of the accent color, the way Googlebook's setup art takes its colors from the theme: the tile,
// the big shapes, details on them, the bright tone, and ink on the bright tone.
function tone(state) {
    const [r, g, b] = state.accent ?? hex(0x3584e4);
    const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min, l = (max + min) / 2;
    const hue = d === 0 ? 0 : 60 * (max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4);
    const k = d === 0 ? 0 : Math.min(1, d / (1 - Math.abs(2 * l - 1)) / 0.7);
    return {hue, k};
}

function palette(state) {
    const {hue, k} = tone(state);
    return state.dark
        ? {bg: hsl(hue, 0.19 * k, 0.09), deep: hsl(hue, 0.42 * k, 0.34), mid: hsl(hue, 0.48 * k, 0.6),
            hi: hsl(hue, k, 0.88), ink: hsl(hue, 0.48 * k, 0.22)}
        : {bg: hsl(hue, 0.5 * k, 0.93), deep: hsl(hue, 0.76 * k, 0.87), mid: hsl(hue, 0.63 * k, 0.72),
            hi: hsl(hue, 0.45 * k, 0.5), ink: WHITE};
}

function roundedRect(cr, x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2);
    cr.newSubPath();
    cr.arc(x + w - r, y + r, r, -Math.PI / 2, 0);
    cr.arc(x + w - r, y + h - r, r, 0, Math.PI / 2);
    cr.arc(x + r, y + h - r, r, Math.PI / 2, Math.PI);
    cr.arc(x + r, y + r, r, Math.PI, Math.PI * 1.5);
    cr.closePath();
}

function box(cr, x, y, w, h, r, rgb, alpha = 1) {
    if (w <= 0 || h <= 0)
        return;
    roundedRect(cr, x, y, w, h, r);
    cr.setSourceRGBA(...rgb, alpha);
    cr.fill();
}

function disc(cr, x, y, r, rgb, alpha = 1) {
    cr.arc(x, y, Math.max(0, r), 0, TAU);
    cr.setSourceRGBA(...rgb, alpha);
    cr.fill();
}

function line(cr, points, width, rgb, alpha = 1) {
    cr.moveTo(...points[0]);
    for (const p of points.slice(1))
        cr.lineTo(...p);
    cr.setLineWidth(width);
    cr.setSourceRGBA(...rgb, alpha);
    cr.stroke();
}

// Scales paint() around (cx, cy); nothing is drawn at 0.
function scaled(cr, s, cx, cy, paint) {
    if (s <= 0.001)
        return;
    cr.save();
    cr.translate(cx, cy);
    cr.scale(s, s);
    cr.translate(-cx, -cy);
    paint();
    cr.restore();
}

// The scalloped "cookie" from the Material shape set.
function cookie(cr, cx, cy, R, lobes, depth, rot = 0) {
    for (let i = 0; i <= 120; i++) {
        const a = i / 120 * TAU;
        const r = R * (1 + depth * Math.cos(lobes * a));
        const x = cx + r * Math.cos(a + rot), y = cy + r * Math.sin(a + rot);
        if (i === 0)
            cr.moveTo(x, y);
        else
            cr.lineTo(x, y);
    }
    cr.closePath();
}

// A four-point sparkle with pinched sides.
function sparkle(cr, cx, cy, R, rot = 0) {
    const q = R * 0.17;
    cr.save();
    cr.translate(cx, cy);
    cr.rotate(rot);
    cr.moveTo(0, -R);
    for (let i = 0; i < 4; i++) {
        const a = -Math.PI / 2 + i * Math.PI / 2, b = a + Math.PI / 2, m = a + Math.PI / 4;
        const p0 = [R * Math.cos(a), R * Math.sin(a)], p1 = [R * Math.cos(b), R * Math.sin(b)];
        const k = [q * Math.SQRT2 * Math.cos(m), q * Math.SQRT2 * Math.sin(m)];
        cr.curveTo(p0[0] + (k[0] - p0[0]) * 2 / 3, p0[1] + (k[1] - p0[1]) * 2 / 3,
            p1[0] + (k[0] - p1[0]) * 2 / 3, p1[1] + (k[1] - p1[1]) * 2 / 3, p1[0], p1[1]);
    }
    cr.closePath();
    cr.restore();
}

// The Andromeda pointer's outline (cursors/source/svg/default.svg), tip at (x, y).
function pointer(cr, x, y, s, fill, edge, lean = 0) {
    const pts = [[7, 4.5], [7, 24], [11.6, 19.8], [14.7, 26.8], [18.3, 25.2], [15.3, 18.4], [21.6, 18.4]];
    cr.save();
    cr.translate(x, y);
    cr.rotate(lean);
    cr.scale(s, s);
    cr.translate(-7, -4.5);
    cr.moveTo(...pts[0]);
    for (const p of pts.slice(1))
        cr.lineTo(...p);
    cr.closePath();
    cr.setLineWidth(4.6);
    cr.setSourceRGBA(...edge, 1);
    cr.strokePreserve();
    cr.setLineWidth(1.6);
    cr.setSourceRGBA(...fill, 1);
    cr.strokePreserve();
    cr.fill();
    cr.restore();
}

// A picture: a sun and two hills.
function pictureMark(cr, x, y, s, rgb) {
    disc(cr, x + 0.66 * s, y + 0.3 * s, 0.12 * s, rgb);
    cr.moveTo(x + 0.12 * s, y + 0.84 * s);
    cr.lineTo(x + 0.4 * s, y + 0.44 * s);
    cr.lineTo(x + 0.58 * s, y + 0.68 * s);
    cr.lineTo(x + 0.7 * s, y + 0.56 * s);
    cr.lineTo(x + 0.88 * s, y + 0.84 * s);
    cr.closePath();
    cr.setLineWidth(0.07 * s);
    cr.setSourceRGBA(...rgb, 1);
    cr.strokePreserve();
    cr.fill();
}

function scene(cr, width, height, state, draw) {
    const s = Math.min(width, height) / SIZE;
    if (s <= 0)
        return;
    const c = palette(state);
    cr.save();
    cr.translate(Math.round((width - SIZE * s) / 2), Math.round((height - SIZE * s) / 2));
    cr.scale(s, s);
    cr.setLineCap(Cairo.LineCap.ROUND);
    cr.setLineJoin(Cairo.LineJoin.ROUND);
    roundedRect(cr, 0, 0, SIZE, SIZE, 24);
    cr.clip();
    cr.setSourceRGB(...c.bg);
    cr.paint();
    draw(c, s);
    cr.restore();
}

// The logo's tilt.
const TILT = -28 * Math.PI / 180;

/* ---------- Welcome: where Googlebook's welcome has a cookie sun over soft hills, ours has the
   Andromeda galaxy, flat, turning over the same kind of hills ---------- */

// A smooth line through evenly spaced heights (Catmull-Rom), closed along the bottom of the tile.
function hills(cr, heights, rgb) {
    const step = 340 / (heights.length - 1);
    const at = i => [-25 + step * i, heights[Math.max(0, Math.min(heights.length - 1, i))]];
    cr.moveTo(-25, SIZE + 30);
    cr.lineTo(...at(0));
    for (let i = 0; i < heights.length - 1; i++) {
        const [p0, p1, p2, p3] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
        cr.curveTo(p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6,
            p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6, p2[0], p2[1]);
    }
    cr.lineTo(315, SIZE + 30);
    cr.closePath();
    cr.setSourceRGB(...rgb);
    cr.fill();
}

// The silhouettes each layer of hills moves through, one after another, and back to the first.
const BACK_HILLS = [
    [182, 170, 192, 230, 244, 240, 238],
    [244, 228, 194, 174, 194, 230, 244],
    [234, 244, 234, 206, 180, 172, 182],
];
const FRONT_HILLS = [
    [252, 246, 238, 242, 254, 260, 262],
    [260, 258, 250, 240, 236, 246, 252],
    [242, 238, 246, 258, 258, 250, 246],
];
const drift = bezier(0.6, 0, 0.4, 1);

function morph(shapes, t) {
    const at = ((t % 12) + 12) % 12 / 4, i = Math.floor(at), p = drift(at - i);
    return shapes[i % 3].map((y, n) => mix(y, shapes[(i + 1) % 3][n], p));
}

// Kept clear of everything the turning arms sweep through.
const SKY = [[48, 46, 10, 3, 0.4], [122, 20, 6, 4, 2.1], [256, 152, 8, 5, 4.0], [30, 88, 5.5, 4, 5.2], [274, 98, 5, 3, 1.3]];
// Loose stars between the arms: [radius, angle] in the galaxy's own plane.
// Each has a twin half a turn away, so the galaxy looks the same every half turn and the loop has no seam.
const LOOSE = [[60, 3.25], [84, 1.25], [104, 1.8], [64, 2.75]].flatMap(([r, a]) => [[r, a], [r, a + Math.PI]]);

function welcome(cr, width, height, t, state = {}) {
    scene(cr, width, height, state, c => {
        t ??= 12;
        // The entrance plays once: the hills come up, then the galaxy rises from below the tile, behind
        // them, and opens.
        const rise = inOut(seg(t, 0.3, 1.6)), open = spring(seg(t, 0.5, 2.3));
        const cx = 150, cy = mix(330, 100, rise) + 3 * Math.sin(t * TAU / 6);
        const size = mix(0.3, 1, open);
        const spin = -Math.PI * t / 12;
        const plane = (r, a) => {
            const x = r * size * Math.cos(a + spin), y = r * size * Math.sin(a + spin) * 0.55;
            return [cx + x * Math.cos(TILT) - y * Math.sin(TILT), cy + x * Math.sin(TILT) + y * Math.cos(TILT)];
        };
        // Sparkles in the sky.
        SKY.forEach(([x, y, r, beats, phase], i) => {
            const pop = spring(seg(t, 1.3 + i * 0.18, 2.1 + i * 0.18));
            if (pop <= 0.001)
                return;
            sparkle(cr, x, y, r * pop * (0.78 + 0.22 * Math.sin(phase + t * beats * TAU / 12)));
            cr.setSourceRGBA(...c.hi, 1);
            cr.fill();
        });
        // Two flat arms, widest at the core and tapering to a round tip.
        for (const start of [0, Math.PI]) {
            const side = [], other = [];
            for (let i = 0; i <= 48; i++) {
                const s = i / 48, a = start + s * 1.2 * Math.PI, r = 6 + 112 * s ** 0.9;
                const w = 4.5 + 15 * (1 - s) ** 0.65;
                side.push(plane(r + w, a));
                other.unshift(plane(Math.max(0, r - w), a));
            }
            cr.moveTo(...side[0]);
            for (const p of side.slice(1))
                cr.lineTo(...p);
            for (const p of other)
                cr.lineTo(...p);
            cr.closePath();
            cr.setSourceRGB(...c.mid);
            cr.setLineWidth(3);
            cr.strokePreserve();
            cr.fill();
            // Stars carried along the arm.
            for (const [s, r] of [[0.5, 5.5], [0.7, 4.5], [0.88, 3.2]])
                disc(cr, ...plane(6 + 112 * s ** 0.9, start + s * 1.2 * Math.PI), r * size, c.hi);
        }
        for (const [r, a] of LOOSE)
            disc(cr, ...plane(r, a), (r > 80 ? 2.2 : 3) * size, c.mid);
        // The core: the cookie, turning slowly the other way.
        cookie(cr, cx, cy, 27 * size * (1 + 0.04 * Math.sin(t * TAU / 4)), 8, 0.1, t * TAU / 48);
        cr.setSourceRGB(...c.hi);
        cr.fill();
        // Soft hills in front, always changing shape.
        const up = 130 * (1 - decel(seg(t, 0, 1.2)));
        cr.save();
        cr.translate(0, up);
        hills(cr, morph(BACK_HILLS, t), c.deep);
        hills(cr, morph(FRONT_HILLS, t + 2), c.deep.map((v, i) => mix(v, c.bg[i], 0.4)));
        cr.restore();
    });
}

/* ---------- Glint: wiggle the pointer over something, then ask about it ---------- */

function arcPoint(from, via, to, u) {
    const v = 1 - u;
    return [v * v * from[0] + 2 * v * u * via[0] + u * u * to[0], v * v * from[1] + 2 * v * u * via[1] + u * u * to[1]];
}

function glint(cr, width, height, t, state = {}) {
    scene(cr, width, height, state, c => {
        const tip = state.point;
        t = tip ? 4.5 : (t ?? 4.5) % 6;
        const leave = inOut(seg(t, 4.9, 5.4));
        const found = spring(seg(t, 2.0, 2.7)) * (1 - leave);
        const ask = spring(seg(t, 2.5, 3.2)) * (1 - leave);
        // Typed a word at a time.
        const typed = (inOut(seg(t, 3.3, 3.6)) + inOut(seg(t, 3.68, 3.98)) + inOut(seg(t, 4.06, 4.36))) / 3;
        // The thing on screen: a picture. It gives a little when it is noticed, and gets an outline.
        scaled(cr, 1 + 0.04 * bump(t - 2.0), 109, 115, () => {
            box(cr, 40, 46, 138, 138, 38, c.deep);
            pictureMark(cr, 52, 58, 114, c.mid);
            if (found > 0.001) {
                roundedRect(cr, 40 - 9 * found, 46 - 9 * found, 138 + 18 * found, 138 + 18 * found, 38 + 9 * found);
                cr.setLineWidth(5);
                cr.setSourceRGBA(...c.hi, Math.min(1, found));
                cr.stroke();
            }
        });
        // The question, with the assistant's sparkle, rises into place.
        if (ask > 0.001) {
            cr.pushGroup();
            cr.save();
            cr.translate(0, 16 * (1 - ask));
            box(cr, 34, 208, 222, 52, 26, c.hi);
            sparkle(cr, 62, 234, 13);
            cr.setSourceRGBA(...c.ink, 1);
            cr.fill();
            box(cr, 86, 226, 6 + 132 * typed, 16, 8, c.ink, 0.9);
            if ((typed > 0 && typed < 1) || Math.floor(t * 2) % 2 === 0)
                box(cr, 97 + 132 * typed, 223, 4, 22, 2, c.ink);
            cr.restore();
            cr.popGroupToSource();
            cr.paintWithAlpha(clamp(ask * 1.8));
        }
        // The pointer curves in, wiggles (leaning into each turn), and stays while the question is typed.
        const p = inOut(seg(t, 0.35, 1.15)) * (1 - inOut(seg(t, 5.15, 5.95)));
        const [bx, by] = arcPoint([222, 92], [196, 144], [112, 108], p);
        const wig = seg(t, 1.2, 2.05);
        const env = Math.max(0, Math.sin(wig * Math.PI)) ** 0.7;
        const px = tip?.[0] ?? bx + Math.sin(wig * TAU * 2.5) * 16 * env;
        const py = tip?.[1] ?? by;
        if (found > 0.001) {
            // The sparkle keeps a gap around itself, so it never runs into the outline or the picture.
            // Beside the pointer; on its other side near the tile's right edge, and never off the tile.
            const sx = px + 44 > SIZE - 22 ? px - 30 : px + 44, sy = Math.max(22, Math.min(SIZE - 22, py + 2));
            const onPicture = sx > 40 && sx < 178 && sy > 46 && sy < 184;
            sparkle(cr, sx, sy, 15 * Math.min(1.2, found) * (1 + 0.07 * Math.sin(t * TAU / 1.5)));
            cr.setLineWidth(7);
            cr.setSourceRGBA(...(onPicture ? c.deep : c.bg), 1);
            cr.strokePreserve();
            cr.setSourceRGBA(...c.hi, 1);
            cr.fill();
        }
        if (!tip)
            pointer(cr, px, py, 2.9, c.hi, c.bg, Math.cos(wig * TAU * 2.5) * 0.16 * env);
    });
}

/* ---------- Swoop Share: send a file to a nearby device, then get one back ---------- */

function quickShare(cr, width, height, t, state = {}) {
    scene(cr, width, height, state, c => {
        t = (t ?? 2.68) % 6;
        const LAP = [100, 160], PHONE = [234, 150 + 2.5 * Math.sin(t * TAU / 3)];
        // One file at a time: it pops up on its device, winds up, swoops over, lands and is taken in,
        // while the next one is already appearing on the other side.
        const TRIPS = [
            {start: 0, from: LAP, to: PHONE, via: [172, 10], turn: 0.45, photo: true},
            {start: 3, from: PHONE, to: LAP, via: [162, 292], turn: -0.45},
        ];
        const local = trip => ((t - trip.start) % 6 + 6) % 6;
        const launch = trip => bump(local(trip) - 0.74), land = trip => bump(local(trip) - 1.84);
        // Laptop: leans back as its file leaves, gives as one lands.
        cr.save();
        cr.translate(-4 * launch(TRIPS[0]), 0);
        scaled(cr, 1 + 0.045 * land(TRIPS[1]), 100, 172, () => {
            box(cr, 24, 104, 152, 112, 18, c.deep);
            box(cr, 10, 222, 180, 15, 7.5, c.mid);
        });
        cr.restore();
        // Phone: floats, and does the same.
        cr.save();
        cr.translate(PHONE[0] + 4 * launch(TRIPS[1]), PHONE[1]);
        cr.rotate(0.1 + 0.025 * Math.sin(t * TAU / 6 + 1));
        cr.scale(1 + 0.06 * land(TRIPS[0]), 1 + 0.06 * land(TRIPS[0]));
        box(cr, -34, -66, 68, 132, 18, c.deep);
        box(cr, -10, -57, 20, 5, 2.5, c.mid);
        cr.restore();
        for (const trip of TRIPS) {
            const l = local(trip);
            if (l >= 3.3)
                continue;
            const {from, via, to} = trip;
            const flight = x => inOut(seg(x, 0.7, 1.85));
            const fly = flight(l), speed = clamp((flight(l + 0.03) - flight(l - 0.03)) / 0.06 / 1.9);
            const wind = Math.sin(Math.PI * seg(l, 0.4, 0.8));
            const u = fly - 0.05 * wind;
            for (const delay of [0, 0.16]) {
                const ring = seg(l, 1.8 + delay, 2.55 + delay);
                if (ring > 0 && ring < 1) {
                    cr.arc(to[0], to[1], 26 + 32 * decel(ring), 0, TAU);
                    cr.setLineWidth(1.5 + 3 * (1 - ring));
                    cr.setSourceRGBA(...c.mid, 0.9 * (1 - ring));
                    cr.stroke();
                }
            }
            // A short tail while it moves.
            for (let i = 1; i <= 4 && speed > 0.03; i++) {
                if (u - i * 0.05 > 0)
                    disc(cr, ...arcPoint(from, via, to, u - i * 0.05), 7.5 - 1.3 * i, c.mid, speed * (0.6 - 0.11 * i));
            }
            // It fades in from half size and fades out as it is taken in, so it is never a stray dot.
            const shown = spring(seg(l, 0, 0.6)) * (1 - accel(seg(l, 2.7, 3.2)));
            if (shown <= 0.001)
                continue;
            const k = (0.5 + 0.5 * shown) * (1 - 0.08 * wind) * (1 + 0.09 * bump(l - 1.86)) *
                (1 + 0.12 * Math.sin(Math.PI * fly));
            const [x, y] = arcPoint(from, via, to, u);
            const heading = Math.atan2((1 - u) * (via[1] - from[1]) + u * (to[1] - via[1]),
                (1 - u) * (via[0] - from[0]) + u * (to[0] - via[0]));
            cr.save();
            cr.translate(x, y);
            // Stretched along its path while it is fast.
            cr.rotate(heading);
            cr.scale(1 + 0.2 * speed, 1 - 0.1 * speed);
            cr.rotate(-heading);
            cr.rotate(trip.turn * Math.sin(Math.PI * fly) + 0.1 * clamp((x - LAP[0]) / (PHONE[0] - LAP[0])));
            cr.scale(k, k);
            cr.pushGroup();
            if (trip.photo) {
                box(cr, -25, -25, 50, 50, 14, c.hi);
                pictureMark(cr, -21, -21, 42, c.ink);
            } else {
                box(cr, -22, -26, 44, 52, 11, c.hi);
                box(cr, -13, -14, 26, 6, 3, c.ink, 0.9);
                box(cr, -13, -2, 26, 6, 3, c.ink, 0.9);
                box(cr, -13, 10, 15, 6, 3, c.ink, 0.9);
            }
            cr.popGroupToSource();
            cr.paintWithAlpha(clamp(shown * 2.2));
            cr.restore();
        }
    });
}

/* ---------- Phone Link: scan the code to get the app; later the phone's battery and notifications show here ---------- */

function chip(cr, c, x, y, w, kind) {
    box(cr, x, y, w, 34, 17, c.deep);
    if (kind === 'battery') {
        box(cr, x + 12, y + 10, 30, 14, 4.5, c.mid);
        box(cr, x + 12, y + 10, 21, 14, 4.5, c.hi);
        box(cr, x + 43, y + 13.5, 3.5, 7, 1.7, c.mid);
        box(cr, x + 56, y + 12, w - 72, 10, 5, c.mid);
    } else {
        disc(cr, x + 20, y + 17, 8, c.hi);
        box(cr, x + 36, y + 12, w - 52, 10, 5, c.mid);
    }
}

function phoneLink(cr, width, height, t, state = {}) {
    scene(cr, width, height, state, (c, scale) => {
        t = (t ?? 4) % 6;
        const leave = inOut(seg(t, 5.0, 5.6));
        // The code, drawn as setup draws it today: still, on whole pixels, with its quiet zone.
        box(cr, 16, 16, 164, 164, 16, WHITE);
        const physical = (state.pixelScale ?? 1) * scale;
        const raster = (state.rasterScale ?? 1) * scale;
        const max = Math.floor(4.1 * physical);
        let pixels = max;
        while (pixels > 1 && Math.abs(pixels * raster / physical - Math.round(pixels * raster / physical)) > 0.001)
            pixels--;
        if (pixels === 1)
            pixels = Math.max(1, max);
        const unit = pixels / physical;
        const extent = (QR_SIZE + 8) * unit;
        const qx = Math.round((98 - extent / 2) * raster) / raster;
        const qy = Math.round((98 - extent / 2) * raster) / raster;
        cr.setAntialias(Cairo.Antialias.NONE);
        for (let row = 0; row < QR_SIZE; row++) {
            for (let col = 0; col < QR_SIZE; col++) {
                if (qrModule(col, row))
                    cr.rectangle(qx + (col + 4) * unit, qy + (row + 4) * unit, unit, unit);
            }
        }
        cr.setSourceRGB(0, 0, 0);
        cr.fill();
        cr.setAntialias(Cairo.Antialias.DEFAULT);
        // The phone frames the code: the corners close in and settle.
        const aim = spring(seg(t, 0.3, 1.0)) * (1 - leave);
        if (aim > 0.001) {
            const g = 16 - 9 * aim, a = 16 - g, b = 180 + g, n = 20;
            for (const [cx, cy, dx, dy] of [[a, a, 1, 1], [b, a, -1, 1], [a, b, 1, -1], [b, b, -1, -1]])
                line(cr, [[cx + dx * n, cy], [cx, cy], [cx, cy + dy * n]], 5, c.hi, Math.min(1, aim * 2));
        }
        // What shows up on this computer once the phone is paired: its battery and its notifications.
        [[200, 126, 'battery', 2.6, 5.08], [242, 142, 'note', 2.85, 4.96]].forEach(([y, w, kind, at, out]) => {
            const p = spring(seg(t, at, at + 0.7)) * (1 - inOut(seg(t, out, out + 0.5)));
            if (p <= 0.001)
                return;
            cr.pushGroup();
            chip(cr, c, 16 + 28 * (1 - p), y, w, kind);
            cr.popGroupToSource();
            cr.paintWithAlpha(clamp(p * 1.8));
        });
        // The phone floats, leans in to scan, and gets the app.
        cr.save();
        cr.translate(239 - 5 * bump(t - 0.9), 205 + 2 * Math.sin(t * TAU / 3));
        cr.rotate(-0.12 + 0.025 * Math.sin(t * TAU / 6));
        box(cr, -38, -74, 76, 148, 21, c.hi);
        box(cr, -31, -67, 62, 134, 15, c.deep);
        box(cr, -10, -60, 20, 5, 2.5, c.mid);
        const got = spring(seg(t, 1.2, 1.9)) * (1 - leave);
        // It fades in as it grows, so it is never a stray dot on the screen.
        cr.pushGroup();
        scaled(cr, 0.5 + 0.5 * got, 0, 4, () => {
            cookie(cr, 0, 4, 22, 8, 0.09, t * TAU / 24);
            cr.setSourceRGBA(...c.hi, 1);
            cr.fill();
            const drop = 5 * decel(seg(t, 1.5, 2.2));
            line(cr, [[0, -9 + drop], [0, 2 + drop]], 4.5, c.ink);
            line(cr, [[-6, -3 + drop], [0, 3 + drop], [6, -3 + drop]], 4.5, c.ink);
            line(cr, [[-9, 14], [9, 14]], 4.5, c.ink);
        });
        cr.popGroupToSource();
        cr.paintWithAlpha(clamp(got * 2.2));
        cr.restore();
    });
}

/* ---------- Web suggestions: type in search, suggestions come from the web ---------- */

function webSuggestions(cr, width, height, t, state = {}) {
    scene(cr, width, height, state, c => {
        t = (t ?? 3.6) % 6;
        // Typed a word at a time, cleared in one go.
        const typed = (inOut(seg(t, 0.5, 0.8)) + inOut(seg(t, 0.9, 1.2)) + inOut(seg(t, 1.3, 1.6))) / 3 *
            (1 - inOut(seg(t, 4.95, 5.5)));
        // The search field.
        box(cr, 24, 38, 242, 60, 30, c.hi);
        cr.arc(57, 66, 10, 0, TAU);
        cr.setLineWidth(5);
        cr.setSourceRGBA(...c.ink, 1);
        cr.stroke();
        line(cr, [[64.5, 73.5], [72, 81]], 5, c.ink);
        box(cr, 88, 60, 118 * typed, 16, 8, c.ink, 0.9);
        if ((typed > 0.001 && typed < 1) || Math.floor(t * 2) % 2 === 0)
            box(cr, 88 + (typed > 0.001 ? 118 * typed + 5 : 0), 56, 4, 24, 2, c.ink);
        // Suggestions drop in from the web one after another and settle; the last one in leaves first.
        [[112, 130], [160, 156], [208, 104]].forEach(([y, w], i) => {
            const at = 1.7 + i * 0.16, out = 4.5 + (2 - i) * 0.12;
            const inn = spring(seg(t, at, at + 0.75)), gone = inOut(seg(t, out, out + 0.45));
            const a = clamp(inn * 2) * (1 - gone);
            if (a <= 0.001)
                return;
            cr.save();
            cr.translate(0, -20 * (1 - inn) - 10 * gone);
            box(cr, 24, y, 242, 40, 20, c.deep, a);
            // A globe: these come from the web.
            cr.arc(50, y + 20, 9, 0, TAU);
            cr.setLineWidth(2.6);
            cr.setSourceRGBA(...c.mid, a);
            cr.stroke();
            cr.save();
            cr.translate(50, y + 20);
            cr.scale(0.45, 1);
            cr.arc(0, 0, 9, 0, TAU);
            cr.restore();
            cr.setLineWidth(2.2);
            cr.stroke();
            line(cr, [[41, y + 20], [59, y + 20]], 2.2, c.mid, a);
            box(cr, 72, y + 14, w * (0.5 + 0.5 * decel(seg(t, at + 0.1, at + 0.8))), 12, 6, c.mid, a);
            cr.restore();
        });
    });
}

/* ---------- Dictation: speak, release, and text appears in the field ---------- */

function dictation(cr, width, height, t, state = {}) {
    scene(cr, width, height, state, c => {
        t = (t ?? 4.2) % (DURATIONS.dictation / 1000);
        box(cr, 34, 72, 222, 52, 18, c.deep);

        const clear = inOut(seg(t, 5.2, 5.8));
        let x = 52, caret = x;
        [54, 38, 64].forEach((w, i) => {
            const start = 3 + i * 0.2;
            const appear = inOut(seg(t, start, start + 0.3));
            const wordX = x - 8 * (1 - appear);
            if (appear > 0 && clear < 1) {
                box(cr, wordX, 91, w, 14, 7, c.mid, appear * (1 - clear));
                caret = wordX + w + 8;
            }
            x += w + 8;
        });
        if ((t >= 3 && t < 3.7) || Math.floor(t * 2) % 2 === 0)
            box(cr, mix(caret, 52, clear), 85, 4, 26, 2, c.hi);

        const enter = seg(t, 0.2, 0.7);
        const leave = inOut(seg(t, 2.7, 3));
        const opacity = enter * (1 - leave);
        if (opacity <= 0)
            return;
        const scale = mix(mix(0.6, 1, spring(enter)) * (1 + 0.06 * bump(t - 2.6)), 0.6, leave);
        cr.save();
        cr.translate(145, 206 + 12 * (1 - inOut(enter)));
        cr.scale(scale, scale);
        cr.pushGroup();
        box(cr, -66, -24, 132, 48, 24, c.hi);
        box(cr, -40, -15, 10, 18, 5, c.ink);
        cr.arc(-35, -3, 8, 0, Math.PI);
        cr.setLineWidth(2);
        cr.setSourceRGB(...c.ink);
        cr.stroke();
        line(cr, [[-35, 5], [-35, 11]], 2, c.ink);
        line(cr, [[-40, 11], [-30, 11]], 2, c.ink);
        for (let i = 0; i < 5; i++) {
            const h = t >= 0.7 && t < 2.6 ? 8 + 18 * Math.abs(Math.sin(TAU * (t / 0.7 + i * 0.23))) : 8;
            box(cr, -10 + 12 * i, -h / 2, 6, h, 3, c.ink);
        }
        cr.popGroupToSource();
        cr.paintWithAlpha(opacity);
        cr.restore();
    });
}

export const ILLUSTRATIONS = {welcome, glint, quickShare, phone: phoneLink, webSuggestions, dictation};
