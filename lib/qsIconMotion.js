import Cairo from 'cairo';

import {cubicBezier} from './easing.js';
import {compileSvgPath} from './svgPath.js';

// Geometry and keyframes from docs/specs/90-qs-icon-motion-reference.html.
const WIFI = 'M8 1.992188c-2.617188 0-5.238281.933593-7.195312 2.808593l-.496094.480469c-.398438.378906-.410156 1.011719-.03125 1.410156.382812.398438 1.015625.410156 1.414062.03125l.5-.476562c3.085938-2.957032 8.53125-2.957032 11.617188 0l.5.476562c.398437.378906 1.03125.367188 1.414062-.03125.378906-.398437.367188-1.03125-.03125-1.410156l-.496094-.484375C13.238281 2.925781 10.617188 1.992188 8 1.992188M7.96875 6c-1.570312.011719-3.128906.628906-4.207031 1.8125l-.5.550781c-.179688.195313-.277344.453125-.261719.71875.011719.265625.128906.515625.328125.695313.195313.179687.453125.273437.71875.257812.265625-.011718.515625-.128906.695313-.328125l.496093-.546875c1.277344-1.402344 4.160157-1.496094 5.523438.003906l.5.542969c.175781.199219.425781.316407.691406.328125.265625.015625.523437-.078125.722656-.257812.195313-.179688.3125-.429688.324219-.695313.011719-.261719-.082031-.523437-.261719-.71875l-.5-.546875C11.117188 6.582031 9.535156 5.988281 7.96875 6M8 10c-.511719 0-1.023438.195312-1.414062.585938-.78125.78125-.78125 2.046874 0 2.828124s2.046874.78125 2.828124 0 .78125-2.046874 0-2.828124C9.023438 10.195312 8.511719 10 8 10';
const BT = 'M7.585938.089844C7.230469.253906 7 .609375 7 1v5.296875L4.65625 4.25c-.414062-.363281-1.042969-.324219-1.40625.089844-.363281.417968-.324219 1.046875.09375 1.410156L5.910156 8 3.34375 10.25c-.417969.363281-.457031.992188-.09375 1.40625.363281.417969.992188.457031 1.40625.09375L7 9.703125V15c0 .390625.230469.746094.585938.910156.359374.160156.777343.101563 1.070312-.160156l4-3.5C12.875 12.0625 13 11.789062 13 11.5s-.125-.5625-.34375-.75L9.515625 8l3.140625-2.75C12.875 5.0625 13 4.789062 13 4.5s-.125-.5625-.34375-.75l-4-3.5c-.292969-.261719-.710938-.324219-1.070312-.160156M9 3.203125 10.484375 4.5 9 5.796875zm0 7L10.484375 11.5 9 12.796875z';
const BELL = 'M8 1a1 1 0 0 0-1 1v.6A4.5 4.5 0 0 0 3.5 7v3.5L2 12v1h12v-1l-1.5-1.5V7A4.5 4.5 0 0 0 9 2.6V2a1 1 0 0 0-1-1zM6.5 14a1.5 1.5 0 0 0 3 0z';
const VPN = 'm1.99609 1.14062v4.48438c0 2.21484 1.19922 4.25391 3.13281 5.33594l2.86719 1.60547 2.87109-1.60547c1.93359-1.08203 3.12891-3.12109 3.12891-5.33594v-4.48438l-6-1.19922zm10.8047 1.80078-0.804687-0.980468v3.66406c0 1.49219-0.800782 2.86328-2.10547 3.58984l-2.38281 1.33203h0.976563l-2.37891-1.33203c-1.30469-0.726563-2.10938-2.09766-2.10938-3.58984v-3.66406l-0.800782 0.980468 5-1h-0.394531z M6.996094 12.257812c-.292969.171876-.535156.414063-.710938.703126H3c-.550781 0-1 .449218-1 1 0 .550781.449219 1 1 1h3.25C6.601562 15.601562 7.269531 15.996094 8 16c.730469-.003906 1.402344-.398438 1.75-1.039062h3.261719c.550781 0 1-.449219 1-1 0-.550782-.449219-1-1-1H9.71875c-.175781-.289063-.417969-.53125-.710938-.703126-.675781-.398437-1.347656-.398437-2.011718 0M8 12.988281c.554688 0 1.007812.449219 1.007812 1.003907C9.007812 14.550781 8.554688 15 8 15s-1.007812-.449219-1.003906-1.007812C6.992188 13.4375 7.445312 12.988281 8 12.988281';
const VPN_OFF = 'M8-.058594 2.171875 1.10547 1.53125.46875l-1.0625 1.0625 14 14 1.0625-1.0625-3.964844-3.964844C13.085938 9.359375 14 7.558594 14 5.625V1.140625zM7.996094 1.98047l4 .800781V5.625c0 1.398438-.707032 2.6875-1.867188 3.441406L3.996094 2.9375v-.15625zm-6 3.144531v.5c0 2.214844 1.199218 4.253906 3.132812 5.335938l2.101563 1.175781c-.078125.035156-.15625.078125-.234375.125-.292969.167969-.535156.410156-.710938.699219H3c-.550781 0-1 .449218-1 1 0 .550781.449219 1 1 1h3.246094C6.597656 15.601562 7.269531 15.996094 8 16c.730469-.003906 1.398438-.398438 1.75-1.039062h2.085938l-2-2H9.71875c-.175781-.289063-.417969-.53125-.714844-.699219-.078125-.050781-.15625-.089844-.238281-.125l.15625-.085938-2.851563-2.851562c-.648437-.375-1.175781-.90625-1.535156-1.535157zM8 12.988281c.554688 0 1.007812.449219 1.003906 1.003907C9.007812 14.550781 8.554688 15 8 15s-1.007812-.449219-1.007812-1.007812c0-.554688.453124-1.003907 1.007812-1.003907';
const CELL = 'M1.957031 2.023438c-.125.003906-.25.054687-.34375.152343l-.238281.25C.441406 3.394531-.023437 4.699219-.023437 6S.441406 8.605469 1.375 9.574219l.238281.25c.1875.199219.503907.203125.699219.015625.199219-.191406.207031-.503906.015625-.703125l-.234375-.25C.625 7.355469.625 4.648438 2.09375 3.113281l.234375-.25c.191406-.199219.183594-.511719-.015625-.703125-.097656-.09375-.226562-.140625-.355469-.136718m12.039063 0c-.128906-.003907-.257813.042968-.355469.136718-.199219.191406-.203125.503906-.015625.703125l.238281.25c1.46875 1.535157 1.46875 4.242188 0 5.773438l-.238281.25c-.1875.199219-.183594.511719.015625.703125.199219.1875.511719.183594.703125-.015625l.238281-.246094C15.511719 8.605469 15.976562 7.300781 15.976562 6s-.464843-2.601562-1.394531-3.574219l-.238281-.25c-.09375-.097656-.21875-.148437-.347656-.152343M3.457031 3.515625c-.113281.007813-.222656.046875-.3125.128906l-.273437.25c-.613282.554688-.90625 1.34375-.902344 2.125.007812.777344.3125 1.550781.902344 2.085938l.273437.25c.203125.1875.519531.171875.703125-.03125s.171875-.519531-.03125-.703125L3.542969 7.375c-.699219-.636719-.746094-2.070312 0-2.75l.273437-.246094c.203125-.183594.214844-.496094.03125-.703125-.105468-.113281-.25-.167969-.390625-.160156m8.992188 0c-.125.007813-.25.058594-.34375.160156-.183594.207031-.167969.519531.035156.703125l.273437.246094c.742188.679688.695313 2.113281 0 2.75l-.273437.246094c-.203125.183594-.21875.5-.035156.703125.1875.203125.5.21875.707031.03125l.269531-.25c.589844-.535157.894531-1.308594.902344-2.085938.007813-.78125-.289063-1.570312-.902344-2.125l-.269531-.25c-.101562-.09375-.234375-.132812-.363281-.128906M4.75 5c-.289062 0-.550781.164062-.675781.425781-.125.257813-.089844.566407.089843.792969L7 9.761719V16h2V9.761719l2.835938-3.542969c.179687-.226562.214843-.535156.089843-.792969C11.800781 5.164062 11.539062 5 11.25 5zm1.5625 1.5h3.375L8 8.613281z';
const CELL_OFF = 'm1.53125.46875-1.0625 1.0625 14 14 1.0625-1.0625L15 13.9375V2c0-.554688-.445312-1-1-1h-1c-.554688 0-1 .445312-1 1v8.9375l-1-1V5c0-.554688-.445312-1-1-1H9c-.554688 0-1 .445312-1 1v1.9375zm2.730469 6.855469C4.101562 7.503906 4 7.738281 4 8v6c0 .554688.445312 1 1 1h1c.554688 0 1-.445312 1-1v-3.9375zM1 10c-.554688 0-1 .445312-1 1v3c0 .554688.445312 1 1 1h1c.554688 0 1-.445312 1-1v-3c0-.554688-.445312-1-1-1zm7 1.0625V14c0 .554688.445312 1 1 1h1c.535156 0 .964844-.414062.996094-.941406z';
const PLANE = 'M6.496094 1c-.792969 0-.78125.035156-.53125 1.03125L7.589844 7h-4.5l-1.21875-1.78125C1.730469 5.011719 1.75 5 1.527344 5h-.21875c-.425782 0-.28125.4375-.28125.4375L1.308594 8l-.28125 2.5625s-.140625.4375.25.4375h.25c.210937 0 .203125-.007812.34375-.21875L3.089844 9h4.5l-1.625 4.9375C5.703125 14.984375 5.699219 15 6.496094 15c.433594 0 .433594-.011719.71875-.5l3.6875-5.5h3.09375c.554687 0 1-.445312 1-1s-.445313-1-1-1h-3.09375l-3.6875-5.5c-.265625-.457031-.28125-.5-.65625-.5z';
const BAL = [
    'M3.5 0c-.257812 0-.515625.101562-.707031.292969l-2.5 2.5c-.390625.390625-.390625 1.027343 0 1.414062l2.5 2.5c.386719.390625 1.023437.390625 1.414062 0l2.5-2.5c.386719-.386719.386719-1.023437 0-1.414062l-2.5-2.5C4.011719.101562 3.753906 0 3.5 0m0 1.996094L5.003906 3.5 3.5 5.003906 1.992188 3.5z',
    'M12.5 0C10.566406 0 9 1.566406 9.003906 3.496094c-.003906 1.933594 1.5625 3.5 3.496094 3.5s3.5-1.566406 3.5-3.5C16 1.566406 14.433594 0 12.5 0m0 1.996094c.828125 0 1.5.671875 1.503906 1.5C14 4.328125 13.328125 5 12.5 5S11 4.328125 11 3.496094c0-.828125.671875-1.5 1.5-1.5',
    'M7.933594 8.996094c-.335938.019531-.640625.207031-.808594.496094l-2.320312 4c-.386719.667968.089843 1.503906.863281 1.503906H10.3125c.769531 0 1.246094-.835938.863281-1.503906l-2.320312-4c-.191407-.324219-.546875-.515626-.921875-.496094',
    'M1.996094 6.996094h12c.554687 0 1 .449218 1 1 0 .550781-.445313 1-1 1h-12c-.550782 0-1-.449219-1-1 0-.550782.449218-1 1-1',
];
const PERF = [
    'M16 9.972656C16 7.117188 14.484375 4.433594 12 3 9.527344 1.570312 6.472656 1.570312 4 3 1.515625 4.433594 0 7.117188 0 9.972656c0 .550782.449219 1 1 1h1c.550781 0 1-.449218 1-1-.03125-.433594-.335938-.796875-.761719-.898437C2.523438 7.292969 3.425781 5.640625 5 4.734375c1.859375-1.074219 4.140625-1.074219 6 0 1.574219.90625 2.476562 2.558594 2.761719 4.339844-.425781.101562-.730469.464843-.761719.898437 0 .550782.449219 1 1 1h1c.550781 0 1-.449218 1-1',
    'm11 5.667969-4.480469 4.972656c-.007812.007813-.015625.015625-.023437.027344-.125.136719-.226563.292969-.308594.460937-.472656 1-.046875 2.191406.949219 2.667969.996093.472656 2.191406.046875 2.664062-.949219.070313-.148437.121094-.304687.152344-.464844h.003906l.007813-.054687.007812-.042969c.003906-.011718.003906-.023437.003906-.035156z',
];
const SAVER = [
    'm.84375 15.398438 10.5-10c.199219-.1875.207031-.503907.019531-.707032-.191406-.199218-.507812-.207031-.707031-.015625l-10.5 10c-.199219.191407-.207031.507813-.019531.707031.191406.199219.507812.207032.707031.015626',
    'M5.5 11.039062h4c.277344 0 .5-.226562.5-.5 0-.277343-.222656-.5-.5-.5h-4c-.277344 0-.5.222657-.5.5 0 .273438.222656.5.5.5',
    'M8 8.460938V5.539062c0-.277343-.222656-.5-.5-.5s-.5.222657-.5.5v2.921876c0 .277343.222656.5.5.5s.5-.222657.5-.5',
    'M1 16h7c4.414062 0 8-3.585938 8-8V1c0-.550781-.449219-1-1-1H8C3.585938 0 0 3.585938 0 8v3c0 .550781.449219 1 1 1s1-.449219 1-1V8c0-3.324219 2.675781-6 6-6h7l-1-1v7c0 3.324219-2.675781 6-6 6H1c-.550781 0-1 .449219-1 1s.449219 1 1 1',
];
const NIGHT_CORE = 'M8 3C5.238281 3 3 5.238281 3 8s2.238281 5 5 5c2.199219 0 4.066406-1.421875 4.738281-3.394531C12.210938 9.855469 11.621094 10 11 10c-2.210938 0-4-1.789062-4-4 0-1.1875.519531-2.253906 1.34375-2.988281C8.230469 3.003906 8.113281 3 8 3';
const ROT = 'M6.976562-.019531c-.800781.007812-1.59375.3125-2.203124.910156L2 3.597656V3c0-.550781-.449219-1-1-1s-1 .449219-1 1v3c0 .550781.449219 1 1 1h3c.550781 0 1-.449219 1-1s-.449219-1-1-1h-.574219l2.753907-2.707031c.367187-.359375 1.246093-.367188 1.601562-.019531l5.519531 5.4375c.390625.390624 1.023438.382812 1.410157-.011719.390624-.390625.382812-1.023438-.007813-1.410157L9.183594.871094C8.570312.269531 7.773438-.019531 6.976562-.019531m-4.828124 8.03125c-.316407-.046875-.636719.058593-.859376.289062-.386718.390625-.386718 1.023438.007813 1.410157l5.484375 5.378906c.617188.609375 1.4375.875 2.242188.882812.804687.007813 1.636718-.246094 2.265624-.871094L14 12.414062V13c0 .550781.449219 1 1 1s1-.449219 1-1v-3c0-.550781-.449219-1-1-1h-3c-.550781 0-1 .449219-1 1s.449219 1 1 1h.585938L9.875 13.710938c-.15625.15625-.476562.285156-.832031.28125-.355469 0-.691407-.140626-.863281-.304688L2.699219 8.289062c-.148438-.148437-.339844-.246093-.550781-.277343';
const MIC = ['M8 0C6.339844 0 5 1.339844 5 3v5c0 1.660156 1.339844 3 3 3s3-1.339844 3-3V3c0-1.660156-1.339844-3-3-3', 'M2 6v2.011719c0 2.964843 2.164062 5.429687 5 5.90625V16h2v-2.082031c2.835938-.476563 5-2.941407 5-5.90625V6h-1.5v2.011719c0 2.5-1.992188 4.488281-4.5 4.488281s-4.5-1.988281-4.5-4.488281V6z'];
const FONT = 'M3 5.012v2h1.92c-.055 0 .084.159.084.082v.924H4c-1.716 0-3.03 1.125-3.055 2.484-.012.68.306 1.363.862 1.822.555.46 1.315.7 2.193.7h3.004v-5.93c0-1.171-.887-2.082-2.084-2.082zm1 5.006h1.004v1.005H4c-.52 0-.794-.137-.92-.242-.126-.104-.136-.172-.135-.244.003-.144.085-.52 1.055-.52zM7.996 4v9.023H11c.939 0 1.769-.372 2.299-.959.53-.586.766-1.336.756-2.066a3.079 3.079 0 0 0-.791-2.043C12.737 7.378 11.92 7 11 7H9.996V4zm2 5H11c.422 0 .626.126.787.303.162.177.264.447.268.722.004.276-.089.53-.24.698-.152.167-.356.3-.815.3H9.996z';
const A11Y = 'M8.017 0a8 8 0 1 0 0 16 8 8 0 0 0 0-16m0 2a2 2 0 1 1 0 4 2 2 0 0 1 0-4M3.51 6c.016 0 .032 0 .048.002 0 0 3.015.248 4.46.248 1.444 0 4.458-.248 4.458-.248a.5.5 0 0 1 .395.852c-.193.193-.293.182-.426.22a16.18 16.18 0 0 1-2.428.426c.05 1.877.084 3.307.354 4.2.15.492.297.853.41 1.113.057.13.104.233.143.326.039.092.093.121.093.361a.5.5 0 0 1-.853.354c-.228-.229-.4-.527-.64-.936a37.55 37.55 0 0 1-.76-1.371c-.399-.747-.614-1.18-.747-1.443-.132.262-.347.696-.746 1.443-.252.472-.519.962-.76 1.371-.24.409-.412.707-.64.936a.5.5 0 0 1-.854-.354c0-.24.055-.269.094-.361l.143-.327c.113-.26.26-.62.41-1.113.27-.892.304-2.322.353-4.199-.9-.07-1.517-.235-2.427-.426-.133-.038-.233-.027-.426-.22A.5.5 0 0 1 3.51 6';
const FOCUS_BASE = 'M9.13 17.98V16.12H2.39V17.98H9.13Z';
const FOCUS_HEAD = 'M15.23 7.74H12.76V4.77H14.18L15.23 7.74Z M6.5 15.12V7.11C6.5 6.99 6.54 6.9 6.61 6.83C6.68 6.75 6.78 6.72 6.89 6.72H10.9V8.86 C10.9 9.06 10.97 9.24 11.12 9.38C11.26 9.53 11.44 9.6 11.64 9.6H16.85 C17.09 9.6 17.3 9.5 17.46 9.3C17.61 9.08 17.63 8.84 17.52 8.6L15.93 4.11 C15.78 3.75 15.56 3.46 15.25 3.24C14.93 3.02 14.58 2.91 14.2 2.91H12.76 C12.3 2.91 11.91 3.06 11.58 3.37C11.24 3.66 11.04 4.03 10.98 4.46V4.86H6.98 C6.33 4.86 5.77 5.09 5.32 5.56C4.85 6.01 4.62 6.56 4.62 7.2V15.12H6.5Z';

export const E = {
    std: cubicBezier(0.2, 0, 0, 1),
    dec: cubicBezier(0.05, 0.7, 0.1, 1),
    acc: cubicBezier(0.3, 0, 0.8, 0.15),
    io: cubicBezier(0.4, 0, 0.2, 1),
    lin: x => x,
};
export const lerp = (a, b, p) => a + (b - a) * p;
export const prog = (t, a, b, e = E.std) => t <= a ? 0 : t >= b ? 1 : e((t - a) / (b - a));

export function kf(t, frames) {
    if (t <= frames[0][0])
        return frames[0][1];
    for (let i = 1; i < frames.length; i++) {
        const [t1, v1, ease = E.std] = frames[i];
        if (t <= t1) {
            const [t0, v0] = frames[i - 1];
            return lerp(v0, v1, ease((t - t0) / (t1 - t0)));
        }
    }
    return frames.at(-1)[1];
}

export function part(cr, draw, {x = 0, y = 0, r = 0, s = 1, sx = s, sy = s,
    cx = 8, cy = 8, opacity = 1} = {}) {
    const alpha = Number(Math.max(0, Math.min(1, opacity)).toFixed(3));
    if (!alpha || !sx || !sy)
        return;
    cr.save();
    cr.translate(x + cx, y + cy);
    cr.rotate(r * Math.PI / 180);
    cr.scale(sx, sy);
    cr.translate(-cx, -cy);
    if (alpha < 1)
        cr.pushGroup();
    draw(cr);
    if (alpha < 1) {
        cr.popGroupToSource();
        cr.paintWithAlpha(alpha);
    }
    cr.restore();
}

export function fillPath(d, rule = Cairo.FillRule.WINDING) {
    const append = compileSvgPath(d);
    return cr => {
        cr.setFillRule(rule);
        append(cr);
        cr.fill();
    };
}

function strokePath(d, width) {
    const append = compileSvgPath(d);
    return (cr, lineWidth = width) => {
        cr.setLineWidth(lineWidth);
        cr.setLineCap(Cairo.LineCap.ROUND);
        cr.setLineJoin(Cairo.LineJoin.ROUND);
        append(cr);
        cr.stroke();
    };
}

export function circle(cr, x, y, radius, width = 0) {
    cr.arc(x, y, radius, 0, 2 * Math.PI);
    if (width) {
        cr.setLineWidth(width);
        cr.stroke();
    } else {
        cr.fill();
    }
}

function roundedRect(cr, x, y, w, h, r = 1) {
    cr.newSubPath();
    cr.arc(x + w - r, y + r, r, -Math.PI / 2, 0);
    cr.arc(x + w - r, y + h - r, r, 0, Math.PI / 2);
    cr.arc(x + r, y + h - r, r, Math.PI / 2, Math.PI);
    cr.arc(x + r, y + r, r, Math.PI, 3 * Math.PI / 2);
    cr.closePath();
    cr.fill();
}

function cutout(cr, body, hole) {
    cr.save();
    cr.pushGroup();
    body(cr);
    cr.setOperator(Cairo.Operator.DEST_OUT);
    cr.setSourceRGB(0, 0, 0);
    hole(cr);
    cr.setOperator(Cairo.Operator.OVER);
    cr.popGroupToSource();
    cr.paint();
    cr.restore();
}

export function slashed(cr, body, p, {a = 1, b = 15, gapW = 3.6,
    cap = Cairo.LineCap.BUTT, gapCap = Cairo.LineCap.BUTT} = {}) {
    if (p <= 0.001) {
        body(cr);
        return;
    }

    const length = (b - a) * Math.SQRT2;
    const stroke = (width, lineCap) => {
        cr.setLineWidth(width);
        cr.setLineCap(lineCap);
        cr.setDash([length, length + 8], Number((length * (1 - p)).toFixed(3)));
        cr.moveTo(a, a);
        cr.lineTo(b, b);
        cr.stroke();
    };

    cr.save();
    cr.pushGroup();
    body(cr);
    cr.setOperator(Cairo.Operator.CLEAR);
    stroke(gapW, gapCap);
    cr.setOperator(Cairo.Operator.OVER);
    cr.popGroupToSource();
    cr.paint();
    cr.restore();

    cr.save();
    stroke(1.5, cap);
    cr.restore();
}

// Cross-swap two whole glyphs. Definitions can use this for dissimilar states.
export function swap(cr, t, out, incoming, d = 0, incomingOnTop = true) {
    const po = prog(t, d, d + 150, E.acc);
    const outgoing = [out, {opacity: 1 - po, s: 1 - 0.4 * po}];
    const arriving = [incoming, {opacity: prog(t, d + 100, d + 250),
        s: kf(t, [[d + 100, 0.6], [d + 330, 1.08, E.dec], [d + 480, 1]])}];
    for (const layer of incomingOnTop ? [outgoing, arriving] : [arriving, outgoing])
        part(cr, ...layer);
}

const wifiArcs = WIFI.split(/(?=M)/).map(d => fillPath(d));
const wifiWindows = [[580, 880], [420, 680], [260, 480]];
const wifiLevels = {
    none: [0.35, 0.35, 0.35], weak: [0.35, 0.35, 1], ok: [0.35, 1, 1], full: [1, 1, 1],
};
const stockBasename = name => name?.replace(/-symbolic$/, '');

function wifiVariant(state, stockName) {
    const name = stockBasename(stockName);
    switch (name) {
    case 'network-wireless-no-route':
    case 'network-wireless-hotspot':
        return null;
    }
    if (state === 'off')
        return 'off';
    switch (name) {
    case 'network-wireless-acquiring':
    case 'network-wireless-offline':
    case 'network-wireless-signal-none':
        return 'none';
    case 'network-wireless-signal-weak':
        return 'weak';
    case 'network-wireless-signal-ok':
        return 'ok';
    default:
        return 'full';
    }
}

const rune = fillPath(BT);
const dots = [[1.5, -1], [14.5, 1]];
const innerWaves = ['M14.24 4.4A7.2 7.2 0 0 1 14.24 11.6', 'M1.76 4.4A7.2 7.2 0 0 0 1.76 11.6']
    .map(compileSvgPath);
const outerWaves = ['M16.3 3.59A9.4 9.4 0 0 1 16.3 12.41', 'M-0.3 3.59A9.4 9.4 0 0 0 -0.3 12.41']
    .map(compileSvgPath);

function waves(cr, paths) {
    cr.setLineWidth(1.2);
    cr.setLineCap(Cairo.LineCap.ROUND);
    for (const path of paths) {
        path(cr);
        cr.stroke();
    }
}

function dot(cr, cx) {
    cr.arc(cx, 8, 1.1, 0, 2 * Math.PI);
    cr.fill();
}

const bell = fillPath(BELL);
const bellSlash = {a: 1.75, b: 14.25, gapW: 4,
    cap: Cairo.LineCap.ROUND, gapCap: Cairo.LineCap.SQUARE};
// Use the SVG's circle path so its antialiased edges match at handoff.
const bellDotCircle = compileSvgPath('M1 0a1 1 0 1 0-2 0 1 1 0 1 0 2 0z');

function bellDotPath(cr, radius) {
    cr.save();
    cr.translate(12.5, 3.5);
    cr.scale(radius, radius);
    bellDotCircle(cr);
    cr.restore();
}

function drawDndBell(cr, body, slash, s, warning = {red: 0xe6, green: 0xd4, blue: 0x90, alpha: 255}) {
    if (!s) {
        slashed(cr, body, slash, bellSlash);
        return;
    }

    slashed(cr, ctx => {
        ctx.save();
        // Leave room for the bell to swing outside the glyph box.
        ctx.rectangle(-16, -16, 48, 48);
        bellDotPath(ctx, 3.6 * s);
        ctx.setFillRule(Cairo.FillRule.EVEN_ODD);
        ctx.clip();
        body(ctx);
        ctx.restore();
    }, slash, bellSlash);

    cr.save();
    const {red, green, blue, alpha} = warning;
    cr.setSourceRGBA(red / 255, green / 255, blue / 255, alpha / 255);
    bellDotPath(cr, 2.5 * s);
    cr.fill();
    cr.restore();
}

const wiredLeftBracket = strokePath('M4.5 3.5L1 8L4.5 12.5', 2);
const wiredRightBracket = strokePath('M11.5 3.5L15 8L11.5 12.5', 2);
const wiredDots = [5, 8, 11].map(cx => ({cx, draw: cr => circle(cr, cx, 8, 1)}));
const wiredCross = strokePath('M6.5 6.5L9.5 9.5M9.5 6.5L6.5 9.5', 2);

function cubicPathLength(d) {
    let length = 0;
    let x, y;
    compileSvgPath(d)({
        moveTo(startX, startY) {
            x = startX;
            y = startY;
        },
        curveTo(x1, y1, x2, y2, x3, y3) {
            const x0 = x, y0 = y;
            for (let i = 1; i <= 64; i++) {
                const u = i / 64;
                const v = 1 - u;
                const start = v ** 3, first = 3 * v * v * u, second = 3 * v * u * u, end = u ** 3;
                const nextX = start * x0 + first * x1 + second * x2 + end * x3;
                const nextY = start * y0 + first * y1 + second * y2 + end * y3;
                length += Math.hypot(nextX - x, nextY - y);
                x = nextX;
                y = nextY;
            }
        },
    });
    return length;
}

const spiralArms = [
    'M10.46 14.94C9.99 15.27 9.51 15.98 8.68 16.16C7.84 16.35 6.78 16.19 5.88 15.55C4.97 14.91 4.23 13.79 4.04 12.42C3.86 11.06 4.24 9.47 5.27 8.17C6.31 6.88 7.99 5.9 9.92 5.71C12.83 5.43 17.93 7.91 20.5 8.31',
    'M7.58 11.51C7.77 10.87 8.33 10.21 9.17 9.89C10.01 9.57 11.12 9.61 12.12 10.15C13.11 10.7 13.98 11.76 14.29 13.1C14.61 14.44 14.37 16.05 13.47 17.4C12.57 18.75 11.01 19.82 9.17 20.14C7.33 20.46 5.22 20.01 3.51 18.76',
].map(d => ({draw: strokePath(d, 2), length: cubicPathLength(d)}));
const spiralHead = strokePath('M17.52 12.14L20.5 8.31L18.83 3.76', 2);

function drawSpiralArms(cr, progress = 1) {
    cr.save();
    for (const {draw, length} of spiralArms) {
        const visible = length * progress;
        if (visible < 0.05)
            continue;
        if (progress < 1)
            cr.setDash([visible, length + 4], 0);
        draw(cr);
    }
    cr.restore();
}

function drawSpiral(cr) {
    drawSpiralArms(cr);
    spiralHead(cr);
}

const vpnOff = fillPath(VPN_OFF);
const vpnOn = fillPath(VPN);
const mobileOff = fillPath(CELL_OFF);
const [mobileOuter, mobileInner, mobileMast] = CELL.split(/(?=M)/).map(d => fillPath(d));
function mobileOn(cr, {outer = 1, inner = 1, outerScale = 1, innerScale = 1} = {}) {
    part(cr, mobileOuter, {opacity: outer, s: outerScale, cy: 6});
    part(cr, mobileInner, {opacity: inner, s: innerScale, cy: 6});
    mobileMast(cr);
}
const plane = fillPath(PLANE);

const [vein, minus, plus, leaf] = SAVER.map(d => fillPath(d));
const [diamond, balanceCircle, triangle, beam] = BAL.map(d => fillPath(d));
const [gauge, needle] = PERF.map(d => fillPath(d));
const POWER_EXIT = 220;
const POWER_LEAD = 160;
const powerProfiles = [
    cr => {
        vein(cr);
        minus(cr);
        plus(cr);
        leaf(cr);
    },
    cr => {
        triangle(cr);
        beam(cr);
        diamond(cr);
        balanceCircle(cr);
    },
    cr => {
        gauge(cr);
        needle(cr);
    },
];

function drawPowerProfile(cr, profile, t) {
    if (profile === 2) {
        part(cr, gauge, {opacity: prog(t, 120, 260),
            s: kf(t, [[120, 0.8], [340, 1, E.dec]])});
        part(cr, needle, {opacity: prog(t, 160, 260), cx: 8.4, cy: 11.9,
            r: kf(t, [[0, -110], [200, -110], [480, 8, E.dec], [640, 0]])});
    } else if (profile === 0) {
        part(cr, vein, {opacity: prog(t, 300, 440)});
        part(cr, minus, {opacity: prog(t, 360, 500)});
        part(cr, plus, {opacity: prog(t, 360, 500)});
        part(cr, leaf, {s: kf(t, [[0, 0], [140, 0], [400, 1.06, E.dec], [560, 1]]),
            cx: 1, cy: 15, opacity: Number(t > 140)});
    } else {
        part(cr, triangle, {opacity: prog(t, 200, 320),
            y: kf(t, [[0, 4], [200, 4], [400, 0, E.dec]])});
        part(cr, ctx => {
            part(ctx, beam, {opacity: prog(t, 120, 240)});
            part(ctx, diamond, {opacity: prog(t, 180, 300),
                y: kf(t, [[0, -4], [180, -4], [380, 0, E.dec]])});
            part(ctx, balanceCircle, {opacity: prog(t, 240, 360),
                y: kf(t, [[0, -4], [240, -4], [440, 0, E.dec]])});
        }, {r: kf(t, [[0, 0], [380, 0], [450, -14, E.io], [550, 12, E.io],
            [650, -8, E.io], [750, 4.5, E.io], [850, -2, E.io], [940, 0, E.io]]), cy: 8.5});
    }
}

// B2 from docs/specs/97-axb35-power-motion-mockups.html.
function exitPowerProfile(cr, profile, t) {
    const motion = prog(t, 0, POWER_EXIT, E.acc);
    const fade = (start, end) => 1 - prog(t, start, end, E.lin);
    if (profile === 2) {
        part(cr, gauge, {s: lerp(1, 0.8, motion), opacity: fade(100, POWER_EXIT)});
        part(cr, needle, {r: -110 * motion, cx: 8.4, cy: 11.9, opacity: fade(120, POWER_EXIT)});
    } else if (profile === 0) {
        part(cr, vein, {opacity: fade(0, 120)});
        part(cr, minus, {opacity: fade(0, 100)});
        part(cr, plus, {opacity: fade(0, 100)});
        part(cr, leaf, {s: 1 - motion, cx: 1, cy: 15});
    } else {
        const opacity = fade(60, 200);
        part(cr, triangle, {y: 4 * motion, opacity});
        part(cr, ctx => {
            part(ctx, beam, {opacity: fade(100, POWER_EXIT)});
            part(ctx, diamond, {y: -4 * motion, opacity});
            part(ctx, balanceCircle, {y: -4 * motion, opacity});
        }, {r: -10 * motion, cy: 8.5});
    }
}

const focusBase = fillPath(FOCUS_BASE);
const focusHead = fillPath(FOCUS_HEAD, Cairo.FillRule.EVEN_ODD);
const focusRays = strokePath('M12.3 10.8L11.7 12.4M14.2 11L14.2 12.8M16.1 10.8L16.7 12.4', 0.9);
function focusLamp(cr, r = 0, rayOpacity = 0, rayY = 0) {
    cr.save();
    cr.scale(16 / 16.6, 16 / 16.6);
    cr.translate(-1.71, -2.15);
    focusBase(cr);
    part(cr, ctx => {
        focusHead(ctx);
        part(ctx, focusRays, {opacity: rayOpacity, y: rayY});
    }, {r, cx: 5.56, cy: 15.12});
    cr.restore();
}

function contrastHalf(cr, radius, sweep, start) {
    cr.save();
    cr.translate(8, 8);
    cr.scale(radius, 6.667);
    if (sweep)
        cr.arc(0, 0, 1, start, start + Math.PI);
    else
        cr.arcNegative(0, 0, 1, start, start - Math.PI);
    cr.restore();
}

function contrast(cr, direction, q) {
    const radius = 6.667;
    const edge = Number((0.333 + (radius - 0.333) * Math.sin(Math.PI * q)).toFixed(3));
    circle(cr, 8, 8, 6.167, 1);
    part(cr, ctx => {
        const sweep = q > 0.5;
        contrastHalf(ctx, radius, sweep, -Math.PI / 2);
        contrastHalf(ctx, edge, sweep, Math.PI / 2);
        ctx.closePath();
        ctx.fill();
    }, {sx: direction});
}

const nightCore = fillPath(NIGHT_CORE);
const nightDots = [[8, 1], [12.95, 3.05], [15, 8], [12.95, 12.95], [8, 15],
    [3.05, 12.95], [1, 8], [3.05, 3.05]].map(([x, y]) => {
    const length = Math.hypot(x - 8, y - 8);
    return [x, y, (x - 8) / length, (y - 8) / length];
});
function nightDot(cr, x, y) {
    // Use quarter arcs, as the symbolic SVG does, at every render scale.
    for (let i = 0; i < 4; i++)
        cr.arc(x, y, 1, i * Math.PI / 2, (i + 1) * Math.PI / 2);
    cr.fill();
}

// K1 Mug from docs/specs/90-keep-awake-reference.html.
const mugShape = 'M2 6.5H11V11A3.5 3.5 0 0 1 7.5 14.5H5.5A3.5 3.5 0 0 1 2 11Z';
const coffee = fillPath(mugShape);
const mugOutline = strokePath(mugShape, 2);
const mugHandle = strokePath('M11 7.5H12A2 2 0 0 1 12 11.5H11', 2);
const mugWisps = ['M4.75 1Q6.15 2.3 4.75 3.6', 'M8.25 1Q9.65 2.3 8.25 3.6'].map(d => strokePath(d, 1.75));
function keepAwake(cr, fill, wisps) {
    if (fill > 0) {
        const y = lerp(14.6, 6.5, fill);
        cr.save();
        cr.rectangle(1, y, 11, 15.6 - y);
        cr.clip();
        coffee(cr);
        cr.restore();
    }
    mugOutline(cr);
    mugHandle(cr);
    mugWisps.forEach((wisp, i) => part(cr, wisp, wisps[i]));
}

export const rotationArrows = fillPath(ROT);
const cameraNose = fillPath('M4 7.43L0.68 4H0V13H0.645L4 9.5Z');
function camera(cr, sy = 1, glint = {}) {
    cutout(cr, ctx => {
        roundedRect(ctx, 4, 3, 12, 11, 3);
        cameraNose(ctx);
    }, ctx => part(ctx, mask => roundedRect(mask, 6, 5, 8, 7), {sy, cx: 10, cy: 8.5}));
    part(cr, ctx => circle(ctx, 10, 8.5, 1.2), {cx: 10, cy: 8.5, ...glint});
}
const cameraRest = cr => camera(cr, 1, {opacity: 0});

const [micCapsule, micHolder] = MIC.map(d => fillPath(d));
const micWaves = strokePath('M13.75 2.2A7.5 7.5 0 0 1 13.75 11.8M2.25 2.2A7.5 7.5 0 0 0 2.25 11.8');
function microphone(cr, y = 0) {
    part(cr, micCapsule, {y});
    micHolder(cr);
}

const locationTicks = [[6.988, 0, 2, 3, 0, -1], [6.988, 13, 2, 3, 0, 1],
    [-0.012, 7, 3, 2, -1, 0], [12.988, 7, 3, 2, 1, 0]];
function location(cr, offset = 0, dotScale = 1) {
    circle(cr, 7.988, 8, 4.96, 1.92);
    for (const [x, y, w, h, ux, uy] of locationTicks)
        roundedRect(cr, x + ux * offset, y + uy * offset, w, h);
    part(cr, ctx => circle(ctx, 7.988, 8, 2), {s: dotScale, cx: 7.988});
}

const eyeShape = fillPath('M216-283Q98-366 40-500q58-134 176-217t264-83q146 0 264 83t176 217q-58 134-176 217t-264 83q-146 0-264-83Z');
const irisHalf = fillPath('M8 5.667A2 2 0 0 0 8 9.667Z');
const closedLid = strokePath('M2.5 7.2Q8 12 13.5 7.2', 1.5);
const lashes = [[5.25, 9, 4.5, 10.7], [8, 9.6, 8, 11.4], [10.75, 9, 11.5, 10.7]]
    .map(([cx, cy, x, y]) => [strokePath(`M${cx} ${cy}L${x} ${y}`, 1.3), cx, cy]);
function openEye(cr, r = 0) {
    cutout(cr, ctx => {
        ctx.save();
        ctx.scale(0.016667, 0.016667);
        ctx.translate(0, 960);
        eyeShape(ctx);
        ctx.restore();
    }, ctx => circle(ctx, 8, 7.667, 3.6));
    circle(cr, 8, 7.667, 2.45, 0.9);
    part(cr, irisHalf, {r, cy: 7.667});
}

const zoomBox = cr => roundedRect(cr, 0.99, 1, 14, 14, 3);
function zoom(cr, boxScale = 1, r = 0, s = 1) {
    part(cr, ctx => cutout(ctx, zoomBox, hole => {
        part(hole, mask => {
            mask.rectangle(6.99, 4, 2, 8);
            mask.rectangle(3.99, 7, 8, 2);
            mask.setFillRule(Cairo.FillRule.WINDING);
            mask.fill();
        }, {r, s, cx: 7.99});
    }), {s: boxScale, cx: 7.99});
}

const [smallLetter, tallLetter] = FONT.split(/(?=M)/).map(d => fillPath(d));
function largeText(cr, small = 1, tall = 1) {
    part(cr, smallLetter, {s: small, cx: 1, cy: 12});
    part(cr, tallLetter, {s: tall, cx: 11, cy: 13});
}

const screenReader = fillPath(A11Y);
const keyboardKeys = [[2, 4, 2], [5, 4, 2], [8, 4, 2], [11, 4, 2], [3, 7, 2],
    [6, 7, 2], [9, 7, 2], [12, 7, 2], [2, 10, 2], [5, 10, 5], [11, 10, 2]];
function keyboard(cr, y = 0, keyOpacity = () => 1) {
    part(cr, ctx => cutout(ctx, body => roundedRect(body, 0, 2, 16, 12, 2.5), mask => {
        keyboardKeys.forEach(([x, row, w], i) => {
            mask.setSourceRGBA(0, 0, 0, Number(keyOpacity(i).toFixed(3)));
            roundedRect(mask, x, row, w, 2, 0.5);
        });
    }), {y});
}

const binary = ['off', 'on'];
const stateVariant = state => state;
const ownedIcon = name => `andromeda-${name}-symbolic`;

// States are the reference keys. draw() and rest() use the caller's source
// color and a 16-unit grid. Duration is in unscaled milliseconds.
const BLUETOOTH = {
    states: [0, 1, 2],
    variant: state => ['off', 'on', 'connected'][state],
    icon: (_state, variant) => ownedIcon(`bluetooth-${variant}`),
    duration: (to, from) => to === 0 ? 400 : to === 1 ? (from === 2 ? 380 : 860) : (from === 0 ? 860 : 520),
    rest(cr, state) {
        slashed(cr, rune, Number(state === 0));
        if (state === 2) {
            for (const [cx] of dots)
                dot(cr, cx);
        }
    },
    draw(cr, {to, from, t}) {
        const dip = () => kf(t, [[0, 1], [150, 0.94], [380, 1]]);
        const drawRune = (slash, s) => part(cr, ctx => slashed(ctx, rune, slash), {s});
        const drawDot = (cx, x, s) => part(cr, ctx => dot(ctx, cx), {x, s: Math.max(s, 0.001), cx, cy: 8});
        const dotsIn = st => dots.forEach(([cx, ux], i) => {
            const a = st + 60 * i;
            const s = kf(t, [[0, 0], [a, 0], [a + 140, 1.3, E.dec], [a + 300, 1]]);
            const x = kf(t, [[0, -2], [a, -2], [a + 140, 0.3, E.dec], [a + 300, 0]]);
            drawDot(cx, ux * x, s);
        });
        const dotsOut = (st, len) => dots.forEach(([cx, ux]) => {
            const q = prog(t, st, st + len, E.acc);
            drawDot(cx, -ux * 2 * q, 1 - q);
        });
        const dotsHidden = () => dots.forEach(([cx]) => drawDot(cx, 0, 0));

        if (from === 0 && to !== 0) {
            drawRune(1 - prog(t, 0, 220), kf(t, [[0, 1], [160, 1], [260, 0.9], [400, 1.08, E.dec], [560, 1]]));
            part(cr, ctx => waves(ctx, innerWaves), {
                opacity: kf(t, [[0, 0], [420, 0], [500, 1], [720, 0]]),
                s: lerp(0.92, 1.06, prog(t, 420, 720, E.dec)),
            });
            part(cr, ctx => waves(ctx, outerWaves), {
                opacity: kf(t, [[0, 0], [520, 0], [600, 1], [860, 0]]),
                s: lerp(0.92, 1.06, prog(t, 520, 860, E.dec)),
            });
            if (to === 2)
                dotsIn(500);
            else
                dotsHidden();
        } else if (to === 2) {
            drawRune(0, kf(t, [[0, 1], [140, 1.06], [360, 1]]));
            dotsIn(60);
        } else if (to === 1) {
            drawRune(0, dip());
            dotsOut(0, 220);
        } else {
            const connected = from === 2;
            drawRune(prog(t, connected ? 80 : 0, connected ? 380 : 300), dip());
            if (connected)
                dotsOut(0, 180);
            else
                dotsHidden();
        }
    },
};

export function paintIconFrame(cr, definition, frame, warning) {
    const {from, to, fromVariant, toVariant, t, ms} = frame;
    if (t === 0)
        definition.rest(cr, from, fromVariant, warning);
    else if (t === ms)
        definition.rest(cr, to, toVariant, warning);
    else
        definition.draw(cr, frame, warning);
}

export const ICON_MOTIONS = {
    wifi: {
        states: binary,
        variant: wifiVariant,
        icon: (state, variant) => ownedIcon(`wifi-${state === 'off' ? 'off' : variant}`),
        duration: to => to === 'on' ? 900 : 360,
        rest(cr, state, variant) {
            const level = wifiLevels[variant] ?? wifiLevels.full;
            slashed(cr, ctx => wifiArcs.forEach((arc, i) => part(ctx, arc, {opacity: level[i]})),
                Number(state === 'off'));
        },
        draw(cr, {to, t, fromVariant, toVariant}) {
            if (to === 'on') {
                const level = wifiLevels[toVariant] ?? wifiLevels.full;
                const signal = prog(t, 800, 900, E.lin);
                slashed(cr, ctx => {
                    const dim = prog(t, 180, 260);
                    wifiArcs.forEach((arc, i) => {
                        const lit = prog(t, ...wifiWindows[i], E.dec);
                        part(ctx, arc, {opacity: (1 - 0.65 * dim * (1 - lit)) * lerp(1, level[i], signal),
                            s: 1 - 0.15 * dim * (1 - lit), cy: 12});
                    });
                }, 1 - prog(t, 0, 220));
            } else {
                const level = wifiLevels[fromVariant] ?? wifiLevels.full;
                const signal = prog(t, 0, 100, E.lin);
                part(cr, ctx => slashed(ctx, body => {
                    wifiArcs.forEach((arc, i) => part(body, arc, {opacity: lerp(level[i], 1, signal)}));
                }, prog(t, 0, 300)), {s: kf(t, [[0, 1], [150, 0.92], [360, 1]])});
            }
        },
    },
    wired: {
        states: binary,
        variant: (state, stockName) => stockBasename(stockName) === 'network-wired-no-route' ? null : state,
        icon: state => ownedIcon(`wired-${state}`),
        duration: to => to === 'on' ? 560 : 420,
        rest(cr, state) {
            const opacity = state === 'on' ? 1 : 0.35;
            part(cr, wiredLeftBracket, {opacity});
            part(cr, wiredRightBracket, {opacity});
            if (state === 'on') {
                for (const {draw} of wiredDots)
                    draw(cr);
            } else {
                wiredCross(cr);
            }
        },
        draw(cr, {to, t}) {
            if (to === 'on') {
                part(cr, wiredLeftBracket, {opacity: lerp(0.35, 1, prog(t, 100, 300)),
                    x: kf(t, [[0, 0], [100, 0], [260, 0.5, E.dec], [460, 0]])});
                part(cr, wiredRightBracket, {opacity: lerp(0.35, 1, prog(t, 140, 340)),
                    x: kf(t, [[0, 0], [140, 0], [300, -0.5, E.dec], [500, 0]])});
                wiredDots.forEach(({cx, draw}, i) => {
                    const a = 240 + 60 * i;
                    part(cr, draw, {s: kf(t, [[a, 0], [a + 120, 1.2, E.dec], [a + 200, 1]]),
                        opacity: prog(t, a, a + 80), cx, cy: 8});
                });
                const px = prog(t, 0, 200, E.acc);
                part(cr, wiredCross, {r: 90 * px, s: 1 - px, cx: 8, cy: 8});
            } else {
                part(cr, wiredLeftBracket, {opacity: lerp(1, 0.35, prog(t, 80, 300))});
                part(cr, wiredRightBracket, {opacity: lerp(1, 0.35, prog(t, 100, 320))});
                wiredDots.forEach(({cx, draw}, i) => {
                    const a = 50 * (2 - i);
                    const q = prog(t, a, a + 120, E.acc);
                    part(cr, draw, {s: 1 - q, opacity: 1 - q, cx, cy: 8});
                });
                part(cr, wiredCross, {s: kf(t, [[0, 0], [150, 0], [330, 1.15, E.dec], [420, 1]]),
                    r: lerp(-90, 0, prog(t, 150, 380, E.dec)), cx: 8, cy: 8});
            }
        },
    },
    bluetooth: BLUETOOTH,
    'nm-bluetooth': BLUETOOTH,
    'quick-share': {
        states: binary,
        variant: stateVariant,
        icon: () => ownedIcon('quick-share'),
        duration: to => to === 'on' ? 760 : 420,
        rest(cr) {
            cr.save();
            cr.scale(0.6667, 0.6667);
            drawSpiral(cr);
            cr.restore();
        },
        draw(cr, {to, t}) {
            cr.save();
            cr.scale(0.6667, 0.6667);
            if (to === 'on') {
                const winding = t < 240;
                part(cr, ctx => {
                    drawSpiralArms(ctx, winding ? 1 - prog(t, 40, 240, E.acc) : prog(t, 260, 620, E.dec));
                    part(ctx, spiralHead, {
                        cx: 20.5, cy: 8.31,
                        s: winding ? 1 : kf(t, [[560, 0.4], [660, 1.12, E.dec], [760, 1]]),
                        opacity: winding ? 1 - prog(t, 0, 120) : prog(t, 560, 640),
                    });
                }, {
                    cx: 9, cy: 13.2,
                    r: kf(t, [[0, 0], [240, -120, E.acc], [660, 0, E.dec]]),
                    s: kf(t, [[0, 1], [240, 0.7, E.acc], [660, 1, E.dec]]),
                });
            } else {
                part(cr, drawSpiral, {
                    cx: 9, cy: 13.2,
                    r: kf(t, [[0, 0], [160, -18], [420, 0]]),
                    s: kf(t, [[0, 1], [160, 0.92], [420, 1]]),
                });
            }
            cr.restore();
        },
    },
    vpn: {
        states: binary,
        variant: stateVariant,
        icon: state => ownedIcon(`vpn-${state}`),
        duration: () => 480,
        rest: (cr, state) => (state === 'on' ? vpnOn : vpnOff)(cr),
        draw(cr, {to, t}) {
            if (to === 'on')
                swap(cr, t, vpnOff, vpnOn);
            else
                swap(cr, t, vpnOn, vpnOff, 0, false);
        },
    },
    mobile: {
        states: binary,
        variant: (state, stockName) => stockName?.startsWith('network-cellular-signal-') ? null : state,
        icon: state => ownedIcon(`mobile-broadband-${state}`),
        duration: to => to === 'on' ? 540 : 600,
        rest: (cr, state) => (state === 'on' ? mobileOn : mobileOff)(cr),
        draw(cr, {to, t}) {
            if (to === 'on') {
                swap(cr, t, mobileOff, ctx => mobileOn(ctx, {
                    inner: prog(t, 300, 430), innerScale: lerp(0.8, 1, prog(t, 300, 430, E.dec)),
                    outer: prog(t, 380, 520), outerScale: lerp(0.8, 1, prog(t, 380, 520, E.dec)),
                }));
            } else {
                swap(cr, t, ctx => mobileOn(ctx, {
                    outer: 1 - prog(t, 0, 120), inner: 1 - prog(t, 60, 180),
                }), mobileOff, 120, false);
            }
        },
    },
    airplane: {
        states: binary,
        variant: stateVariant,
        icon: state => ownedIcon(`airplane-${state}`),
        duration: to => to === 'on' ? 880 : 300,
        clip: true,
        rest: (cr, state) => slashed(cr, plane, Number(state === 'off')),
        draw(cr, {to, t}) {
            if (to === 'on') {
                let x, y, opacity;
                if (t < 460) {
                    const q = prog(t, 180, 440, E.acc);
                    x = 12 * q;
                    y = -2 * q;
                    opacity = 1 - prog(t, 360, 440, E.lin);
                } else {
                    const q = prog(t, 480, 880, E.dec);
                    x = -12 * (1 - q);
                    y = 1.5 * (1 - q);
                    opacity = prog(t, 480, 600, E.lin);
                }
                slashed(cr, ctx => part(ctx, plane, {x, y, opacity}), 1 - prog(t, 0, 200));
            } else {
                slashed(cr, plane, prog(t, 0, 300));
            }
        },
    },
    'power-mode': {
        states: [0, 1, 2],
        variant: state => ['saver', 'balanced', 'performance'][state],
        icon: (_state, variant) => ownedIcon(`power-${variant}`),
        duration: to => POWER_LEAD + (to === 1 ? 940 : 640),
        rest: (cr, state) => powerProfiles[state](cr),
        draw(cr, {from, to, t}) {
            if (t < POWER_EXIT)
                exitPowerProfile(cr, from, t);
            if (t >= POWER_LEAD)
                drawPowerProfile(cr, to, t - POWER_LEAD);
        },
    },
    dnd: {
        states: binary,
        variant: (state, _stockName, unseenDot) => state === 'off' && unseenDot ? 'off-dot' : state,
        icon: (state, variant) => state === 'on' ? 'bell-off-symbolic' :
            variant === 'off-dot' ? 'bell-dot-symbolic' : 'bell-symbolic',
        duration: to => to === 'on' ? 300 : 640,
        rest(cr, state, variant, warning) {
            drawDndBell(cr, bell, Number(state === 'on'), Number(variant === 'off-dot'), warning);
        },
        dotScale({to, t, fromVariant, toVariant}) {
            if (to === 'on')
                return fromVariant === 'off-dot' ? 1 - prog(t, 0, 200, E.acc) : 0;
            return toVariant === 'off-dot' ? prog(t, 220, 460, E.dec) : 0;
        },
        draw(cr, frame, warning) {
            const {to, t} = frame;
            const s = this.dotScale(frame);
            if (to === 'on') {
                drawDndBell(cr, bell, prog(t, 0, 300), s, warning);
            } else {
                const r = kf(t, [[0, 0], [160, 0], [270, 12, E.io], [390, -9, E.io],
                    [510, 5, E.io], [640, 0]]);
                drawDndBell(cr, ctx => part(ctx, bell, {r, cx: 8, cy: 1}),
                    1 - prog(t, 0, 220), s, warning);
            }
        },
    },
    focus: {
        states: binary,
        variant: stateVariant,
        icon: () => ownedIcon('focus'),
        duration: to => to === 'on' ? 640 : 380,
        rest: cr => focusLamp(cr),
        draw(cr, {to, t}) {
            if (to === 'on') {
                focusLamp(cr, kf(t, [[0, 0], [150, -6], [330, 3, E.dec], [640, 0]]),
                    kf(t, [[0, 0], [180, 0], [280, 1], [420, 1], [640, 0]]),
                    kf(t, [[0, -1], [180, -1], [300, 0, E.dec]]));
            } else {
                focusLamp(cr, kf(t, [[0, 0], [140, -4], [380, 0]]));
            }
        },
    },
    'dark-mode': {
        states: binary,
        variant: stateVariant,
        icon: state => ownedIcon(state === 'on' ? 'contrast-on' : 'contrast'),
        duration: () => 560,
        rest: (cr, state) => contrast(cr, 1, Number(state === 'on')),
        draw(cr, {to, t}) {
            contrast(cr, to === 'on' ? 1 : -1, prog(t, 0, 560, E.io));
        },
    },
    'night-light': {
        states: binary,
        variant: stateVariant,
        icon: state => ownedIcon(`night-light-${state}`),
        duration: to => to === 'on' ? 720 : 460,
        rest(cr, state) {
            nightCore(cr);
            if (state === 'on') {
                for (const [cx, cy] of nightDots)
                    nightDot(cr, cx, cy);
            }
        },
        draw(cr, {to, t}) {
            if (to === 'on') {
                part(cr, nightCore, {r: kf(t, [[0, 0], [200, -25], [480, 4, E.dec], [720, 0]])});
                nightDots.forEach(([cx, cy, ux, uy], i) => {
                    const st = 60 + 45 * i;
                    const s = kf(t, [[0, 0], [st, 0], [st + 120, 1.35, E.dec], [st + 300, 1]]);
                    const r = kf(t, [[0, -1.5], [st, -1.5], [st + 120, 0.4, E.dec], [st + 300, 0]]);
                    part(cr, ctx => nightDot(ctx, cx, cy),
                        {x: ux * r, y: uy * r, s: Math.max(s, 0.001), cx, cy});
                });
            } else {
                part(cr, nightCore, {r: kf(t, [[0, 0], [180, 15], [460, 0]])});
                nightDots.forEach(([cx, cy, ux, uy], i) => {
                    const st = 30 * (7 - i);
                    const q = prog(t, st, st + 160, E.acc);
                    part(cr, ctx => nightDot(ctx, cx, cy),
                        {x: -ux * 1.5 * q, y: -uy * 1.5 * q, s: Math.max(1 - q, 0.001), cx, cy});
                });
            }
        },
    },
    'keep-display-on': {
        states: binary,
        variant: stateVariant,
        icon: state => ownedIcon(`keep-awake-${state}`),
        duration: to => to === 'on' ? 760 : 460,
        rest(cr, state) {
            const on = Number(state === 'on');
            keepAwake(cr, on, mugWisps.map(() => ({opacity: on})));
        },
        draw(cr, {to, t}) {
            if (to === 'on') {
                keepAwake(cr, prog(t, 0, 380, E.io), mugWisps.map((_wisp, i) => {
                    const d = i * 90;
                    return {opacity: prog(t, 300 + d, 460 + d),
                        y: 2.2 * (1 - prog(t, 300 + d, 660 + d, E.dec))};
                }));
            } else {
                keepAwake(cr, 1 - prog(t, 120, 440, E.io), mugWisps.map((_wisp, i) => {
                    const d = i * 50;
                    return {opacity: 1 - prog(t, d, d + 200),
                        y: -2 * prog(t, d, d + 200, E.acc)};
                }));
            }
        },
    },
    rotation: {
        states: binary,
        variant: stateVariant,
        icon: () => ownedIcon('rotation'),
        duration: to => to === 'on' ? 540 : 420,
        rest: rotationArrows,
        draw(cr, {to, t}) {
            const r = to === 'on' ? 180 * prog(t, 0, 540, E.io) : kf(t, [[0, 0], [140, -25], [300, 6], [420, 0]]);
            part(cr, rotationArrows, {r});
        },
    },
    camera: {
        states: binary,
        variant: stateVariant,
        icon: () => ownedIcon('camera'),
        duration: to => to === 'on' ? 600 : 380,
        rest: cameraRest,
        draw(cr, {to, t}) {
            if (to === 'on') {
                const sy = kf(t, [[0, 1], [140, 0.1], [420, 1.08, E.dec], [540, 1]]);
                part(cr, ctx => camera(ctx, sy, {
                    opacity: kf(t, [[0, 0], [300, 0], [400, 1], [600, 0]]),
                    s: kf(t, [[300, 0.5], [420, 1]]),
                }), {s: kf(t, [[0, 1], [140, 0.96], [420, 1.04], [600, 1]])});
            } else {
                camera(cr, kf(t, [[0, 1], [160, 0.15], [380, 1]]), {opacity: 0});
            }
        },
    },
    microphone: {
        states: binary,
        variant: stateVariant,
        icon: () => ownedIcon('microphone'),
        duration: to => to === 'on' ? 640 : 380,
        rest: cr => microphone(cr),
        draw(cr, {to, t}) {
            if (to === 'on') {
                microphone(cr, kf(t, [[0, 0], [120, 1.2], [300, -0.6, E.dec], [440, 0]]));
                const s = lerp(0.85, 1.2, prog(t, 220, 640, E.dec));
                part(cr, ctx => micWaves(ctx, Number((1.2 / s).toFixed(3))), {
                    s, cy: 7, opacity: kf(t, [[0, 0], [220, 0], [320, 0.9], [640, 0]]),
                });
            } else {
                microphone(cr, kf(t, [[0, 0], [150, 1.6], [380, 0]]));
            }
        },
    },
    location: {
        states: binary,
        variant: stateVariant,
        icon: () => ownedIcon('location'),
        duration: to => to === 'on' ? 660 : 380,
        rest: cr => location(cr),
        draw(cr, {to, t}) {
            if (to === 'on') {
                location(cr, kf(t, [[0, 0], [100, 0], [260, 1.2, E.dec], [460, 0]]),
                    kf(t, [[0, 1], [120, 0, E.acc], [320, 1.3, E.dec], [480, 1]]));
                const s = lerp(1, 1.8, prog(t, 160, 660, E.dec));
                part(cr, ctx => circle(ctx, 7.988, 8, 5, Number((1.2 / s).toFixed(3))), {
                    s, cx: 7.988, opacity: kf(t, [[0, 0], [160, 0], [161, 0.8, E.lin], [660, 0]]),
                });
            } else {
                location(cr, kf(t, [[0, 0], [150, -1.2], [380, 0]]),
                    kf(t, [[0, 1], [150, 0.7], [380, 1]]));
            }
        },
    },
    'high-contrast': {
        states: binary,
        variant: stateVariant,
        icon: () => ownedIcon('eye-contrast'),
        duration: to => to === 'on' ? 1060 : 480,
        rest: cr => openEye(cr),
        draw(cr, {to, t}) {
            const [c, h, o] = to === 'on' ? [230, 340, 560] : [200, 270, 470];
            const r = to === 'on' ? 360 * prog(t, 580, 1060, E.io) : 0;
            part(cr, ctx => openEye(ctx, r), {
                sy: kf(t, [[0, 1], [c, 0.35, E.acc], [h, 0.35], [o, 1, E.dec]]), cy: 7.667,
                opacity: t < h ? 1 - prog(t, c - 120, c, E.lin) : prog(t, h, h + 140, E.lin),
            });

            const q = t < h ? prog(t, c - 60, c + 80, E.dec) : 1 - prog(t, h, h + 80, E.acc);
            part(cr, ctx => {
                closedLid(ctx);
                for (const [lash, cx, cy] of lashes)
                    part(ctx, lash, {s: Math.max(q, 0.001), cx, cy});
            }, {opacity: t < h ? prog(t, c - 120, c, E.lin) : 1 - prog(t, h + 60, h + 160, E.lin)});
        },
    },
    zoom: {
        states: binary,
        variant: stateVariant,
        icon: () => ownedIcon('zoom'),
        duration: to => to === 'on' ? 540 : 400,
        rest: cr => zoom(cr),
        draw(cr, {to, t}) {
            if (to === 'on') {
                zoom(cr, kf(t, [[0, 1], [120, 0.86], [320, 1.1, E.dec], [540, 1]]),
                    90 * prog(t, 120, 460, E.io), kf(t, [[0, 1], [120, 1], [300, 1.25], [540, 1]]));
            } else {
                zoom(cr, kf(t, [[0, 1], [150, 0.9], [400, 1]]), -90 * prog(t, 0, 400, E.io));
            }
        },
    },
    'large-text': {
        states: binary,
        variant: stateVariant,
        icon: () => ownedIcon('large-text'),
        duration: to => to === 'on' ? 580 : 420,
        rest: cr => largeText(cr),
        draw(cr, {to, t}) {
            if (to === 'on') {
                largeText(cr, kf(t, [[0, 1], [120, 0.85], [580, 1]]),
                    kf(t, [[0, 1], [80, 1], [280, 1.35, E.dec], [580, 1]]));
            } else {
                const s = kf(t, [[0, 1], [160, 0.82], [420, 1]]);
                largeText(cr, s, s);
            }
        },
    },
    'screen-reader': {
        states: binary,
        variant: stateVariant,
        icon: () => ownedIcon('screen-reader'),
        duration: to => to === 'on' ? 640 : 380,
        rest: screenReader,
        draw(cr, {to, t}) {
            if (to === 'on') {
                part(cr, screenReader, {s: kf(t, [[0, 1], [130, 0.88], [330, 1.06, E.dec], [500, 1]]),
                    cx: 8.017});
                const s = lerp(1, 1.35, prog(t, 180, 640, E.dec));
                part(cr, ctx => circle(ctx, 8.017, 8, 8, Number((1 / s).toFixed(3))), {
                    s, cx: 8.017, opacity: kf(t, [[0, 0], [180, 0], [181, 0.7, E.lin], [640, 0]]),
                });
            } else {
                part(cr, screenReader, {s: kf(t, [[0, 1], [150, 0.9], [380, 1]]), cx: 8.017});
            }
        },
    },
    'screen-keyboard': {
        states: binary,
        variant: stateVariant,
        icon: () => ownedIcon('keyboard'),
        duration: to => to === 'on' ? 680 : 420,
        rest: cr => keyboard(cr),
        draw(cr, {to, t}) {
            if (to === 'on') {
                keyboard(cr, kf(t, [[0, 0], [120, 2.5, E.acc], [360, 0, E.dec]]), i => {
                    const st = 200 + 30 * i;
                    return 1 - kf(t, [[0, 0], [st, 0], [st + 70, 1], [st + 160, 0]]);
                });
            } else {
                keyboard(cr, kf(t, [[0, 0], [160, 2], [420, 0]]));
            }
        },
    },
    'sticky-keys': {
        states: binary,
        variant: stateVariant,
        icon: () => ownedIcon('keyboard'),
        duration: to => to === 'on' ? 760 : 400,
        rest: cr => keyboard(cr),
        draw(cr, {to, t}) {
            if (to === 'on') {
                keyboard(cr, kf(t, [[0, 0], [120, 0.8], [260, 0]]), i => {
                    if (i === 8)
                        return 1 - kf(t, [[0, 0], [120, 1], [560, 1], [700, 0]]);
                    if (i === 2)
                        return 1 - kf(t, [[0, 0], [260, 0], [320, 1], [380, 1], [460, 0]]);
                    return 1;
                });
            } else {
                keyboard(cr, 0, i => i === 8 ? 1 - kf(t, [[0, 0], [120, 1], [220, 1], [400, 0]]) : 1);
            }
        },
    },
};
