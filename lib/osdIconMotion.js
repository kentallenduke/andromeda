// Spec 137: which motion an on-screen display's icon plays. Definitions have the shape of
// ICON_MOTIONS (16-unit grid, the caller's source color, unscaled milliseconds).
import {E, ICON_MOTIONS, circle, fillPath, kf, lerp, part, prog, rotationArrows, slashed} from './qsIconMotion.js';

const binary = ['off', 'on'];
// Adwaita's input-touchpad, rotation-locked, media-eject and edit-copy symbolic icons.
const touchpad = fillPath('M3.03125 1C1.363281 1 0 2.363281 0 4.03125v7.9375C0 13.636719 1.363281 15 3.03125 15h8.9375C13.636719 15 15 13.636719 15 11.96875v-7.9375C15 2.363281 13.636719 1 11.96875 1zm0 2h8.9375C12.566406 3 13 3.433594 13 4.03125V10H2V4.03125C2 3.433594 2.4375 3 3.03125 3M2 11h5v2H3.03125C2.4375 13 2 12.566406 2 11.96875zm6 0h5v.96875C13 12.566406 12.566406 13 11.96875 13H8z');
const heldArrows = fillPath('M6.976562 0c-.800781.007813-1.59375.3125-2.203124.910156L2 3.617188v-.597657c0-.550781-.449219-1-1-1s-1 .449219-1 1v3c0 .550781.449219 1 1 1h3c.550781 0 1-.449219 1-1s-.449219-1-1-1h-.574219L6.179688 2.3125c.367187-.359375 1.246093-.367188 1.601562-.019531l5.519531 5.4375c.390625.390625 1.023438.382812 1.410157-.011719.390624-.390625.382812-1.023438-.007813-1.410156L9.183594.890625C8.570312.289062 7.773438 0 6.976562 0M2.03125 8.019531c-.277344-.007812-.546875.097657-.742188.300781-.386718.390626-.386718 1.023438.007813 1.410157l5.484375 5.378906c.613281.605469 1.421875.867187 2.21875.878906v-1.976562c-.339844-.011719-.65625-.148438-.816406-.304688L2.703125 8.308594c-.152344-.148438-.34375-.246094-.550781-.277344-.042969-.007812-.082032-.007812-.121094-.011719');
const padlock = fillPath('m13 9.01953c-1.09766 0-2 0.902344-2 2v1h-1v4h6v-4h-1v-1c0-1.09766-0.902344-2-2-2m0 1c0.5625 0 1 0.4375 1 1v1h-2v-1c0-0.5625 0.4375-1 1-1');
const HELD = 0.34902;
const ejectArrow = fillPath('m6.585938 1.585938-4 4c-.371094.378906-.578126.886718-.582032 1.148437L2 8c0 1 1 1 1 1h10s1 0 1-1V7h-.003906c0-.53125-.207032-1.039062-.582032-1.414062l-4-4C9.039062 1.210938 8.601562.96875 8 1s-1.09375.265625-1.414062.585938');
const ejectBar = fillPath('M3 11c-.554688 0-1 .445312-1 1v1c0 .554688.445312 1 1 1h10c.554688 0 1-.445312 1-1v-1c0-.554688-.445312-1-1-1z');
const copyBack = fillPath('M0 3c0-1.644531 1.355469-3 3-3h5c1.644531 0 3 1.355469 3 3 0 .550781-.449219 1-1 1s-1-.449219-1-1c0-.570312-.429688-1-1-1H3c-.570312 0-1 .429688-1 1v5c0 .570312.429688 1 1 1 .550781 0 1 .449219 1 1s-.449219 1-1 1c-1.644531 0-3-1.355469-3-3z');
const copyFront = fillPath('M5 8c0-1.644531 1.355469-3 3-3h5c1.644531 0 3 1.355469 3 3v5c0 1.644531-1.355469 3-3 3H8c-1.644531 0-3-1.355469-3-3zm2 0v5c0 .570312.429688 1 1 1h5c.570312 0 1-.429688 1-1V8c0-.570312-.429688-1-1-1H8c-.570312 0-1 .429688-1 1');

const TOUCHPAD = {
    duration: to => to === 'on' ? 700 : 380,
    rest: (cr, state) => slashed(cr, touchpad, Number(state === 'off')),
    draw(cr, {to, t}) {
        if (to === 'off') {
            part(cr, ctx => slashed(ctx, touchpad, prog(t, 0, 300)), {s: kf(t, [[0, 1], [150, 0.94], [380, 1]])});
            return;
        }
        slashed(cr, touchpad, 1 - prog(t, 0, 220));
        // A finger taps the pad.
        part(cr, ctx => circle(ctx, 7.5, 6.5, 1.4), {cx: 7.5, cy: 6.5,
            s: kf(t, [[240, 0], [360, 1, E.dec], [480, 0.8], [640, 0]])});
        part(cr, ctx => circle(ctx, 7.5, 6.5, 3, 0.9), {cx: 7.5, cy: 6.5,
            s: lerp(0.4, 1, prog(t, 360, 700, E.dec)), opacity: kf(t, [[360, 0], [400, 0.9], [700, 0]])});
    },
};

const ROTATION = {
    duration: to => to === 'off' ? 540 : 620,
    // off = locked, on = the screen rotates.
    rest(cr, state) {
        if (state === 'on') {
            rotationArrows(cr);
        } else {
            part(cr, heldArrows, {opacity: HELD});
            padlock(cr);
        }
    },
    draw(cr, {to, t}) {
        if (to === 'off') {
            part(cr, rotationArrows, {r: -25 * prog(t, 0, 180), opacity: 1 - prog(t, 60, 200)});
            part(cr, heldArrows, {r: kf(t, [[180, -25], [340, 5], [460, 0]]), opacity: HELD * prog(t, 60, 200)});
            part(cr, padlock, {cx: 13, cy: 12.5, y: -2.5 * (1 - prog(t, 200, 400, E.dec)),
                s: kf(t, [[200, 0.6], [400, 1.1, E.dec], [540, 1]]), opacity: prog(t, 200, 300)});
        } else {
            const lift = prog(t, 0, 160, E.acc);
            part(cr, heldArrows, {opacity: HELD * (1 - prog(t, 60, 200))});
            part(cr, padlock, {cx: 13, cy: 12.5, y: -2.5 * lift, s: 1 - 0.4 * lift, opacity: 1 - prog(t, 0, 160)});
            part(cr, rotationArrows, {r: 180 * prog(t, 80, 620, E.io), opacity: prog(t, 60, 220)});
        }
    },
};

const EJECT = {
    duration: () => 560,
    rest(cr) {
        ejectArrow(cr);
        ejectBar(cr);
    },
    draw(cr, {t}) {
        part(cr, ejectArrow, {y: kf(t, [[0, 0], [90, 0.8], [270, -2.6, E.dec], [450, 0.4], [560, 0]])});
        part(cr, ejectBar, {cy: 13, sy: kf(t, [[0, 1], [90, 0.7], [270, 1, E.dec]])});
    },
};

const COPY = {
    duration: () => 520,
    rest(cr) {
        copyBack(cr);
        copyFront(cr);
    },
    // Before the motion only the original shows.
    start: copyBack,
    draw(cr, {t}) {
        const offset = -5 * (1 - prog(t, 0, 360, E.dec));
        copyBack(cr);
        part(cr, copyFront, {x: offset, y: offset, cx: 10.5, cy: 10.5,
            s: kf(t, [[300, 1], [380, 1.06], [520, 1]]), opacity: prog(t, 0, 120)});
    },
};

const pair = (definition, off, on, states = binary) => [
    [off, {definition, from: states[1], to: states[0]}],
    [on, {definition, from: states[0], to: states[1]}],
];
const event = (name, definition) => [name, {definition, from: 'on', to: 'on', event: true}];

const MOTIONS = new Map([
    ...pair(ICON_MOTIONS.airplane, 'airplane-mode-disabled-symbolic', 'airplane-mode-symbolic'),
    ...pair(ICON_MOTIONS.bluetooth, 'bluetooth-disabled-symbolic', 'bluetooth-active-symbolic', [0, 1]),
    ...pair(TOUCHPAD, 'touchpad-disabled-symbolic', 'input-touchpad-symbolic'),
    ...pair(ROTATION, 'rotation-locked-symbolic', 'rotation-allowed-symbolic'),
    ...pair(ICON_MOTIONS.dnd, 'preferences-system-notifications-symbolic', 'notifications-disabled-symbolic'),
    event('media-eject-symbolic', EJECT),
    event('edit-copy-symbolic', COPY),
]);

// GNOME sends these without text.
const LABELS = new Map([
    ['touchpad-disabled-symbolic', 'Touchpad Disabled'],
    ['input-touchpad-symbolic', 'Touchpad Enabled'],
    ['rotation-locked-symbolic', 'Rotation Locked'],
    ['rotation-allowed-symbolic', 'Rotation Unlocked'],
    ['media-eject-symbolic', 'Eject'],
]);

export function osdLabel(name) {
    return LABELS.get(name) ?? '';
}

// {definition, from, to, event} for an icon that is drawn, or null for one that keeps its texture.
// An event plays on every request; a state plays when the icon changes or the display opens.
export function osdIconMotion(name) {
    return MOTIONS.get(name) ?? null;
}

export function paintOsdIcon(cr, {definition, from, to}, t) {
    cr.save();
    if (definition.clip) {
        cr.rectangle(0, 0, 16, 16);
        cr.clip();
    }
    if (t >= definition.duration(to, from))
        definition.rest(cr, to);
    else if (t > 0)
        definition.draw(cr, {from, to, t});
    else
        (definition.start ?? (ctx => definition.rest(ctx, from)))(cr);
    cr.restore();
}

// Motions of an icon that keeps its texture, as actor transforms in logical px of a 16 px icon.
export const ICON_POP = {
    duration: 380,
    at: t => ({x: 0, scale: kf(t, [[0, 0.6], [230, 1.08, E.dec], [380, 1]]), opacity: prog(t, 0, 150)}),
};
export const ICON_SHAKE = {
    duration: 430,
    at: t => ({x: kf(t, [[0, 0], [70, 1.9], [160, -1.6], [250, 1.1], [340, -0.6], [430, 0]]), scale: 1, opacity: 1}),
};
