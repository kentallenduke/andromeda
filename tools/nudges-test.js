import Gio from 'gi://Gio';

import {nudgePosition} from '../lib/nudgePosition.js';
import {deskNudgeTriggered, localNudgeDay, nudgeBlocker, nudgeContent, NudgeTriggers,
    parseNudgeState, serializeNudgeShown} from '../lib/nudges.js';

function equal(actual, expected, name) {
    if (JSON.stringify(actual) !== JSON.stringify(expected))
        throw new Error(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

const clipboard = 'clipboard';
const desks = 'desks';
const quarters = 'keyboard-quarters';
const allowed = {enabled: true, used: [], sessionMode: 'user', fullscreen: false, dnd: false,
    modal: false, overview: false, shortcutSet: true};
const day = localNudgeDay(new Date(2026, 11, 31, 23, 59, 59));
const nextDay = localNudgeDay(new Date(2027, 0, 1));
equal(day, '2026-12-31', 'local time before midnight');
equal(nextDay, '2027-01-01', 'local year rollover at midnight');
for (const invalid of ['bad JSON', 'null', '[]', '3', '{"__proto__":{"shown":1},"day":"last week"}',
    '{"clipboard":{"shown":-1},"desks":{"shown":"3"},"keyboard-quarters":{"shown":2.5}}'])
    equal(parseNudgeState(invalid), {}, `ignore invalid state ${invalid}`);

for (const id of [clipboard, desks, quarters]) {
    equal(nudgeBlocker(id, {}, day, allowed), null, `${id} can show with empty state`);
    equal(nudgeBlocker(id, {}, day, {...allowed, used: [id]}), 'ineligible', `${id} stops once used`);
    equal(nudgeBlocker(id, {}, day, {...allowed, modal: true}), 'modal', `${id} waits for a modal`);
    equal(nudgeBlocker(id, {}, day, {...allowed, modal: true, overview: true}), 'overview',
        `${id} waits for the overview's hidden signal even when it holds a modal grab`);
}
for (const [rule, value] of Object.entries({enabled: false, sessionMode: 'unlock-dialog', fullscreen: true,
    dnd: true, shortcutSet: false}))
    equal(nudgeBlocker(clipboard, {}, day, {...allowed, overview: true, [rule]: value}), 'ineligible',
        `${rule} drops the trigger even with a transient blocker`);
equal(nudgeBlocker(clipboard, {}, day, {...allowed, sessionMode: 'gdm'}), 'ineligible', 'login suppresses the nudge');

const first = parseNudgeState(serializeNudgeShown({}, clipboard, day));
equal(first, {clipboard: {shown: 1}, day}, 'a show saves count and the local day');
equal(nudgeBlocker(clipboard, first, day, allowed), 'ineligible', 'cannot repeat a nudge that day');
equal(nudgeBlocker(desks, first, day, allowed), 'ineligible', 'all nudges share the daily cap');
equal(nudgeBlocker(clipboard, first, nextDay, allowed), null, 'rollover allows another show');
const second = parseNudgeState(serializeNudgeShown(first, desks, nextDay));
equal(second, {clipboard: {shown: 1}, desks: {shown: 1}, day: nextDay}, 'another show keeps prior counts');
let repeat = first;
for (const date of [nextDay, '2027-01-02']) {
    equal(nudgeBlocker(clipboard, repeat, date, allowed), null, 'eligible up to the third show');
    repeat = parseNudgeState(serializeNudgeShown(repeat, clipboard, date));
}
equal(nudgeBlocker(clipboard, repeat, '2027-01-03', allowed), 'ineligible', 'three shows cap the nudge');
equal(nudgeBlocker(quarters, repeat, '2027-01-03', allowed), null, 'the cap is per tip');

const triggers = new NudgeTriggers();
const minute = 60 * 1000;
equal([0, 1, 10].map(time => triggers.clipboardCopy(time * minute)), [false, false, true],
    'third new copy at the ten-minute boundary');
triggers.shown(clipboard);
equal([11, 12, 23, 24, 25].map(time => triggers.clipboardCopy(time * minute)), [false, false, false, false, true],
    'the rolling window drops expired copies and a new show needs fresh copies');
equal([triggers.dragTile(), triggers.dragTile(), triggers.dragTile()], [false, false, true], 'third drag tile');
equal(triggers.dragTile(), true, 'retry on the next drag if the nudge could not show');
triggers.shown(quarters);
equal(triggers.dragTile(), false, 'the drag count resets after showing');
equal([deskNudgeTriggered(1, 7), deskNudgeTriggered(1, 8), deskNudgeTriggered(1, 9),
    deskNudgeTriggered(2, 8), deskNudgeTriggered(0, 8)], [false, true, true, false, false],
    'eight normal windows or more on a single desk');

const defaults = {
    'clipboard-shortcut': ['<Super>c'],
    'desks-switch-previous': ['<Super><Control>bracketleft'],
    'desks-switch-next': ['<Super><Control>bracketright'],
    'toggle-tiled-left': ['<Super>Left'],
    'toggle-tiled-right': ['<Super>Right'],
    maximize: ['<Super>Up'],
    unmaximize: ['<Super>Down', '<Alt>F5'],
};
const read = (_schema, key) => defaults[key];
const icons = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().get_child('icons');
for (const id of [clipboard, desks, quarters]) {
    const {icon} = nudgeContent(id, read);
    const file = icons.get_child(`${icon}.svg`);
    equal(file.query_file_type(Gio.FileQueryInfoFlags.NONE, null), Gio.FileType.REGULAR, `${id} bundles ${icon}.svg`);
}
equal(nudgeContent(clipboard, read).body, 'Press Super+C to see everything you copied, right at the pointer.', 'clipboard copy');
equal(nudgeContent(desks, read).body, 'Add a desk for each task. Ctrl+Super+[ and ] move between desks.', 'desks copy');
equal(nudgeContent(quarters, read).body, 'Super+← or → fills half the screen. Then Super+↑ or ↓ makes it a quarter.', 'tiling copy');
defaults['clipboard-shortcut'] = ['', 'disabled', '<Primary><Alt>v'];
equal(nudgeContent(clipboard, read).body, 'Press Ctrl+Alt+V to see everything you copied, right at the pointer.', 'live shortcut');
defaults['desks-switch-next'] = ['<Alt>F3'];
equal(nudgeContent(desks, read).body, 'Add a desk for each task. Ctrl+Super+[ and Alt+F3 move between desks.',
    'a different chord shows its own modifiers');
defaults['toggle-tiled-right'] = [];
equal(nudgeContent(quarters, read), null, 'any missing binding in a pair suppresses the nudge');

for (const scale of [1, 2]) {
    const monitor = {x: -1200, y: 30, width: 1200, height: 900};
    const size = {width: 360 * scale, height: 145 * scale};
    const place = (rect, side, options = {}) => {
        const {x, y} = nudgePosition(rect, size, monitor, scale, {side, gap: 12, inset: 0, ...options});
        return [x, y];
    };
    equal(place({x: -1200, y: 830, width: 1200, height: 100}, 'above'),
        [-600 - size.width / 2, 830 - 12 * scale - size.height], `bottom taskbar at scale ${scale}`);
    equal(place({x: -1200, y: 80, width: 50, height: 850}, 'right'),
        [-1150 + 12 * scale, Math.round(505 - size.height / 2)], `left taskbar at scale ${scale}`);
    equal(place({x: -60, y: 80, width: 60, height: 850}, 'left'),
        [-60 - 12 * scale - size.width, Math.round(505 - size.height / 2)], `right taskbar at scale ${scale}`);
    equal(place({x: -1110.4, y: 30, width: 90, height: 50}, 'below', {align: 'start', offset: -130, gap: 10}),
        [-1200, 80 + 10 * scale], `clamped beneath the desk label at scale ${scale}`);
}

print('Nudge triggers, eligibility, state, bundled icons, live shortcuts and placement checks passed');
