import Cairo from 'cairo';

import {cubicBezier} from './easing.js';
import {appendSvgPath, compileSvgPath} from './svgPath.js';

const std = cubicBezier(0.2, 0, 0, 1);
const decel = cubicBezier(0.05, 0.7, 0.1, 1);
const accel = cubicBezier(0.3, 0, 0.8, 0.15);
const clamp = p => Math.min(Math.max(p, 0), 1);
const seg = (t, a, b) => clamp((t - a) / (b - a));
const bump = p => Math.sin(Math.PI * clamp(p));

function backOut(p, s = 1.70158) {
    p = clamp(p);
    const q = p - 1;
    return 1 + (s + 1) * q ** 3 + s * q ** 2;
}

// Spec 91's icon motions, with Shell glyph names.
export const MOTIONS = {
    L1: {
        open: {duration: 520, frame: t => ({
            k: t < 180 ? 1 - 0.34 * accel(seg(t, 0, 180)) : 0.66 + 0.34 * backOut(seg(t, 180, 520), 2.2),
            h: t < 180 ? 1 - accel(seg(t, 0, 150)) : backOut(seg(t, 260, 520), 1.6),
        })},
        close: {duration: 320, frame: t => ({k: 1 - 0.12 * bump(std(seg(t, 0, 320))), h: 1})},
    },
    P3: {
        open: {duration: 480, frame: t => t < 180
            ? {ty: -90 * decel(seg(t, 0, 180)), sc: 1 + 0.06 * decel(seg(t, 0, 180))}
            : {ty: -90 * (1 - backOut(seg(t, 180, 480), 1.7)), sc: 1 + 0.06 * (1 - std(seg(t, 180, 480)))},
        },
        close: {duration: 320, frame: t => ({ty: 60 * bump(std(seg(t, 0, 320)))})},
    },
    P4: {
        connect: {duration: 780, from: 'mobile-off', to: 'phone', frame: t => ({
            glyph: 'phone', slash: 1 - std(seg(t, 0, 300)),
            ring: decel(seg(t, 260, 780)), ringOp: 0.9 * (1 - seg(t, 260, 780)),
        })},
        disconnect: {duration: 320, from: 'phone', to: 'mobile-off', frame: t => ({
            glyph: 'phone', slash: std(seg(t, 0, 300)),
        })},
    },
    P5: {
        note: {duration: 750, frame: t => {
            const w = Math.sin(2 * Math.PI * t / 120);
            return {rot: 18 * w * (1 - seg(t, 480, 750)),
                buzz: (w > 0 ? 1 : 0.4) * (1 - seg(t, 600, 750))};
        }},
    },
    P6: {
        arrive: {duration: 520, from: 'phone', to: 'add-to-home-screen', frame: t => {
            const p = decel(seg(t, 0, 380));
            return {glyph: 'add-to-home-screen', ax: -150 * (1 - p), ay: 150 * (1 - p),
                aop: std(seg(t, 0, 200)), sc: 1 - 0.05 * bump(seg(t, 340, 520))};
        }},
        paired: {duration: 800, from: 'add-to-home-screen', to: 'phone', frame: t => {
            const p = accel(seg(t, 0, 280));
            return {glyph: 'add-to-home-screen', asc: 1 - p, ax: -21 * p, ay: -237 * p,
                aop: 1 - seg(t, 200, 280), cam: t < 240 ? 0 : backOut(seg(t, 240, 560), 2.5),
                ring: decel(seg(t, 320, 800)), ringOp: 0.9 * (1 - seg(t, 320, 800))};
        }},
    },
    // Rev 2: the desk pill's two cards, [x, y, scale, opacity] back to front.
    S1: {
        next: {duration: 460, frame: t => ({cards: shuffle(t, 1)})},
        previous: {duration: 460, frame: t => ({cards: shuffle(t, -1)})},
    },
    M1: {
        open: {duration: 520, frame: t => fan(t < 180 ? 1.6 * decel(seg(t, 0, 180))
            : 1.6 * (1 - backOut(seg(t, 180, 520), 2.0)))},
        close: {duration: 320, frame: t => fan(-0.9 * bump(std(seg(t, 0, 320))))},
    },
    N1: {
        add: {duration: 560, frame: t => {
            const scale = t < 120 ? 1 - 0.6 * accel(seg(t, 0, 120)) : 0.4 + 0.6 * backOut(seg(t, 120, 560), 2.6);
            const opacity = t < 120 ? 1 - 0.7 * seg(t, 0, 120) : 0.3 + 0.7 * seg(t, 120, 300);
            const recoil = bump(seg(t, 120, 420));
            return {cards: [[6, 3, scale, opacity], [2 - recoil, 7 + recoil, 1, 1]]};
        }},
    },
    R1: {
        remove: {duration: 600, frame: t => {
            const p = std(seg(t, 0, 260));
            const q = decel(seg(t, 320, 600));
            return {cards: [[2 + 4 * q, 7 - 4 * q, 1, seg(t, 320, 440)], [6 - 4 * p, 3 + 4 * p, 1, 1 - seg(t, 200, 260)],
                [2, 7, 1 - 0.1 * bump(seg(t, 220, 420)), 1]]};
        }},
    },
};

const DESK_MOTIONS = new Set(['S1', 'M1', 'N1', 'R1']);
const DESK_REST = [[6, 3, 1, 1], [2, 7, 1, 1]];

function shuffle(t, direction) {
    const q = decel(seg(t, 0, 300));
    const out = 1 - seg(t, 0, 240);
    const p = backOut(seg(t, 0, 440), 1.3);
    const pn = decel(seg(t, 140, 460));
    const fadeIn = seg(t, 140, 400);
    if (direction > 0)
        return [[6 + 4 * (1 - pn), 3 - 4 * (1 - pn), 1, fadeIn], [6 - 4 * p, 3 + 4 * p, 1, 1], [2 - 4 * q, 7 + 4 * q, 1, out]];
    return [[6 + 4 * q, 3 - 4 * q, 1, out], [2 + 4 * p, 7 - 4 * p, 1, 1], [2 - 4 * (1 - pn), 7 + 4 * (1 - pn), 1, fadeIn]];
}

function fan(spread) {
    return {cards: [[6 + spread, 3 - spread, 1, 1], [2 - spread, 7 + spread, 1, 1]]};
}

export const DESK_NUMBER_ROLL = 380;

// Rev 2: the number's roll on S1. Offsets are in units of the roll distance; next is +1.
export function deskNumberRoll(t, direction) {
    const p = std(seg(t, 0, DESK_NUMBER_ROLL));
    return {
        newY: direction * (1 - p), newOpacity: std(seg(t, 80, DESK_NUMBER_ROLL)),
        oldY: -direction * p, oldOpacity: 1 - std(seg(t, 0, 220)),
    };
}

const BODY = compileSvgPath('M265.65-25.87q-33.49 0-56.63-22.98-23.15-22.98-23.15-56.24v-749.82q0-32.74 23.52-56.26 23.52-23.53 56.26-23.53h426.7q33.49 0 56.63 23.15 23.15 23.15 23.15 56.64v137.35q18 5.47 30.28 20.84 12.29 15.37 12.29 34.17v72.72q0 20.13-12.29 35.83-12.28 15.7-30.28 21v427.91q0 33.26-23.15 56.24-23.14 22.98-56.63 22.98h-426.7Zm-.56-78.65h427.82v-750.96H265.09v750.96Zm0 0v-750.96 750.96Z');
const CAM = compileSvgPath('M502.54-718.54q9.85-9.85 9.85-23.55 0-13.69-9.85-23.54-9.84-9.85-23.54-9.85t-23.54 9.85q-9.85 9.85-9.85 23.54 0 13.7 9.85 23.55 9.84 9.84 23.54 9.84t23.54-9.84Z');
const ARROW = compileSvgPath('M538.87-490.78v72.26q0 15.79 10.65 26 10.66 10.22 26.31 10.22 15.65 0 25.84-10.61 10.2-10.6 10.2-26.18v-157.13q0-16.63-11.45-28.4t-28.16-11.77H414.57q-15.79 0-26.01 10.65-10.21 10.65-10.21 26.02t10.21 25.85q10.22 10.48 26.01 10.48h73.26L364-419q-10.7 10.61-10.7 25.2 0 14.58 11.04 25.28 10.46 11.26 25.4 11.26 14.93 0 26.3-11.26l122.83-122.26Z');
const OFF = 'M840.3-15.09 38.83-830q-9.13-10.13-9.63-22.92-.5-12.78 9.63-23.26 10.13-10.47 23.26-10.47t23.26 10.69L887.26-61.61q10.13 10.13 9.63 23.26t-10.63 23.26Q876.13-4.95 863-4.95t-22.7-10.14ZM274.7-933h419.08q32.67 0 55.94 23.28Q773-886.45 773-853.78v137.35q18.57 5.47 30.57 20.84 12 15.37 12 34.85v72.04q0 19.93-12 35.87-12 15.94-30.57 20.92v165.74q0 19.8-12.35 29.7-12.36 9.91-27.18 9.91-15.04 0-27.64-9.65-12.61-9.64-12.61-29.4v-488.17H195.48q0-31.93 23.28-55.58Q242.03-933 274.7-933Zm227.84 214.46q9.85-9.85 9.85-23.55 0-13.69-9.85-23.54-9.84-9.85-23.54-9.85t-23.54 9.85q-9.85 9.85-9.85 23.54 0 13.7 9.85 23.55 9.84 9.84 23.54 9.84t23.54-9.84ZM266.22-27q-32.67 0-55.94-23.28Q187-73.55 187-106.22v-667.21l79.22 80.78v586.43H693.5h-.28v-152.43L773-177.3v71.08q0 31.54-22.86 55.38Q727.27-27 694.35-27H266.22Zm167.39-371.65Zm115.3-96.44Z';

const SLASH_LENGTH = Math.hypot(863.6 - 62, -38.3 + 853);

function drawApps(cr, glyphPx, {k = 1, h = 1}) {
    cr.scale(glyphPx / 24, glyphPx / 24);
    const near = 12 + (5.7 - 12) * k;
    const far = 12 + (16.3 - 12) * k;
    for (const [x, y, radius] of [[near, near, 3.5], [far, near, 3.5], [near, far, 3.5],
        [far, far, 3.5], [far, far, 1.8]]) {
        cr.newSubPath();
        // Match the SVG circle's quarter arcs at glyph resolution.
        for (let quarter = 0; quarter < 4; quarter++)
            cr.arc(x, y, radius, quarter * Math.PI / 2, (quarter + 1) * Math.PI / 2);
        cr.closePath();
    }
    cr.setFillRule(Cairo.FillRule.EVEN_ODD);
    cr.fill();

    if (h > 0.03) {
        const start = far + (18.174 - 16.3);
        const end = start + (21.2 - 18.174) * h;
        cr.setLineWidth(1.9);
        cr.setLineCap(Cairo.LineCap.ROUND);
        cr.moveTo(start, start);
        cr.lineTo(end, end);
        cr.stroke();
    }
}

function roundedRect(cr, x, y, width, height, radius) {
    cr.newSubPath();
    cr.arc(x + width - radius, y + radius, radius, -Math.PI / 2, 0);
    cr.arc(x + width - radius, y + height - radius, radius, 0, Math.PI / 2);
    cr.arc(x + radius, y + height - radius, radius, Math.PI / 2, Math.PI);
    cr.arc(x + radius, y + radius, radius, Math.PI, 3 * Math.PI / 2);
    cr.closePath();
}

// Each card first clears its outline grown by 1 unit, which draws the SVG's gap to the card behind it.
function drawDesk(cr, glyphPx, color, cards = DESK_REST) {
    cr.scale(glyphPx / 20, glyphPx / 20);
    cr.pushGroup();
    cr.setFillRule(Cairo.FillRule.EVEN_ODD);
    for (const [x, y, scale, opacity] of cards) {
        if (opacity <= 0.002 || scale <= 0.002)
            continue;
        cr.save();
        cr.translate(x + 6, y + 5);
        cr.scale(scale, scale);
        cr.setOperator(Cairo.Operator.DEST_OUT);
        cr.setSourceRGBA(0, 0, 0, opacity);
        roundedRect(cr, -7, -6, 14, 12, 3);
        cr.fill();
        cr.setOperator(Cairo.Operator.OVER);
        cr.setSourceRGBA(color.red / 255, color.green / 255, color.blue / 255, opacity);
        roundedRect(cr, -6, -5, 12, 10, 2);
        cr.rectangle(-4, -3, 8, 6);
        cr.fill();
        cr.restore();
    }
    cr.popGroupToSource();
    cr.paintWithAlpha(color.alpha / 255);
}

function strokeSlash(cr, width, drawn) {
    cr.setLineWidth(width);
    cr.setLineCap(Cairo.LineCap.ROUND);
    cr.setDash([drawn, SLASH_LENGTH * 2], 0);
    cr.moveTo(62, -853);
    cr.lineTo(863.6, -38.3);
    cr.stroke();
}

function drawPhoneBody(cr, glyph, fr) {
    BODY(cr);
    cr.fill();
    const cameraScale = fr.cam ?? 1;
    if ((glyph === 'phone' || fr.cam != null) && cameraScale > 0) {
        cr.save();
        cr.translate(479, -742);
        cr.scale(cameraScale, cameraScale);
        cr.translate(-479, 742);
        CAM(cr);
        cr.fill();
        cr.restore();
    }
    const arrowOpacity = fr.aop ?? 1;
    const arrowScale = fr.asc ?? 1;
    if (glyph === 'add-to-home-screen' && arrowOpacity > 0 && arrowScale > 0) {
        cr.save();
        cr.translate((fr.ax ?? 0) + 500, (fr.ay ?? 0) - 505);
        cr.scale(arrowScale, arrowScale);
        cr.translate(-500, 505);
        cr.pushGroup();
        ARROW(cr);
        cr.fill();
        cr.popGroupToSource();
        cr.paintWithAlpha(arrowOpacity);
        cr.restore();
    }
}

function drawRing(cr, ring, opacity) {
    cr.save();
    const scale = 1 + 0.28 * ring;
    cr.translate(480, -480);
    cr.scale(scale, scale);
    cr.translate(-480, 480);
    cr.pushGroup();
    // SVG rect x=186, y=-935, width=587, height=909, rx=80.
    cr.newSubPath();
    cr.arc(693, -855, 80, -Math.PI / 2, 0);
    cr.arc(693, -106, 80, 0, Math.PI / 2);
    cr.arc(266, -106, 80, Math.PI / 2, Math.PI);
    cr.arc(266, -855, 80, Math.PI, 3 * Math.PI / 2);
    cr.closePath();
    cr.setLineWidth(36);
    cr.stroke();
    cr.popGroupToSource();
    cr.paintWithAlpha(opacity);
    cr.restore();
}

function drawBuzz(cr, opacity) {
    cr.pushGroup();
    cr.setLineWidth(44);
    cr.setLineCap(Cairo.LineCap.ROUND);
    for (const x of [80, 900]) {
        cr.moveTo(x, -640);
        cr.lineTo(x, -320);
    }
    cr.stroke();
    cr.popGroupToSource();
    cr.paintWithAlpha(opacity);
}

function drawPhone(cr, glyphPx, glyph, fr) {
    glyph = fr.glyph ?? glyph;
    const scale = fr.sc ?? 1;
    cr.scale(glyphPx / 960, glyphPx / 960);
    cr.translate(480, 480);
    cr.rotate((fr.rot ?? 0) * Math.PI / 180);
    cr.scale(scale, scale);
    cr.translate(-480, 480 + (fr.ty ?? 0));

    if (glyph === 'mobile-off') {
        appendSvgPath(cr, OFF);
        cr.fill();
    } else if (fr.slash > 0.004) {
        const drawn = fr.slash * SLASH_LENGTH;
        cr.save();
        cr.pushGroup();
        drawPhoneBody(cr, glyph, fr);
        cr.save();
        cr.setOperator(Cairo.Operator.CLEAR);
        strokeSlash(cr, 150, drawn);
        cr.restore();
        cr.popGroupToSource();
        cr.paint();
        cr.restore();

        cr.save();
        strokeSlash(cr, 65, drawn);
        cr.restore();
    } else {
        drawPhoneBody(cr, glyph, fr);
    }
    if (fr.ringOp > 0)
        drawRing(cr, fr.ring, fr.ringOp);
    if (fr.buzz > 0)
        drawBuzz(cr, fr.buzz);
}

export function draw(cr, {id, key, t = 0, color, glyphPx, glyph = 'phone', from, to}) {
    const transition = MOTIONS[id]?.[key];
    let frame = {};
    if (transition) {
        // The preview's moving slash, marks and arrow differ from the static
        // icons. Use the actual rest glyph at both ends of playback.
        if (t <= 0)
            glyph = from ?? transition.from ?? glyph;
        else if (t >= transition.duration)
            glyph = to ?? transition.to ?? glyph;
        else {
            glyph = from ?? glyph;
            frame = transition.frame(t);
        }
    }

    cr.save();
    cr.setSourceRGBA(color.red / 255, color.green / 255, color.blue / 255, color.alpha / 255);
    if (id === 'L1')
        drawApps(cr, glyphPx, frame);
    else if (DESK_MOTIONS.has(id))
        drawDesk(cr, glyphPx, color, frame.cards);
    else
        drawPhone(cr, glyphPx, glyph, frame);
    cr.restore();
}
