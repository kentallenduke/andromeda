import GLib from 'gi://GLib';

import {defaultDeskName, deskName, deskSwitcherPlacement, effectiveDeskSwitcherPlacement,
    isDefaultDeskName, limitDeskName} from '../lib/desksSettings.js';

function equal(actual, expected, label) {
    if (actual !== expected)
        throw new Error(`${label}: expected ${expected}, got ${actual}`);
}

const longName = '🪐'.repeat(27) + 'e\u0301';
const names = ['', 'Desk 99', 'Desktop 99', 'Work', longName];
const wm = {get_strv: () => [...names]};
equal(defaultDeskName(15), 'Desktop 16', 'one-based default');
for (const name of ['', 'Desk 2', 'Desktop 002'])
    equal(isDefaultDeskName(name), true, name);
for (const name of ['desk 2', 'Desktop 2a', ' Desk 2', 'Desktop', 'Desktop -2', 'Work'])
    equal(isDefaultDeskName(name), false, name);
for (const [index, expected] of ['Desktop 1', 'Desktop 2', 'Desktop 3', 'Work', longName, 'Desktop 6'].entries())
    equal(deskName(wm, index), expected, `name at ${index}`);
equal(limitDeskName(longName), '🪐'.repeat(27) + 'e', 'limit counts code points');
equal(limitDeskName('🪐'.repeat(29)), '🪐'.repeat(28), 'limit preserves supplementary characters');
equal(limitDeskName('Work'), 'Work', 'short custom name');

for (const legacy of [null, false, true]) {
    for (const placement of [null, 'taskbar', 'top-bar', 'gnome']) {
        for (const taskbar of [true, false]) {
            const userValues = {
                'desk-label-enabled': legacy === null ? null : new GLib.Variant('b', legacy),
                'desk-switcher-placement': placement === null ? null : new GLib.Variant('s', placement),
            };
            const settings = {
                get_user_value: key => userValues[key],
                get_boolean: key => {
                    equal(key, 'taskbar-enabled', 'fallback key');
                    return taskbar;
                },
            };
            const raw = placement ?? (legacy === false ? 'gnome' : 'taskbar');
            equal(deskSwitcherPlacement(settings), raw, 'raw placement');
            equal(effectiveDeskSwitcherPlacement(settings), raw === 'taskbar' && !taskbar ? 'top-bar' : raw,
                'effective placement');
        }
    }
}
print('desks-settings: PASS');
