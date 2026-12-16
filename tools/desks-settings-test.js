import {defaultDeskName, deskName, isDefaultDeskName, limitDeskName} from '../lib/desksSettings.js';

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

print('desks-settings: PASS');
