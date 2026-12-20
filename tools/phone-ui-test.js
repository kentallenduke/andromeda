// No display, real settings or session bus: gjs -m tools/phone-ui-test.js
import {phoneView, pairingNotification} from '../lib/phoneState.js';

const assert = (value, message) => { if (!value) throw new Error(message); };
const checks = {available: true, missing: [], soft: []};
const running = {state: 'running', checks, conflict: null, error: null};
const phone = {id: 'pixel', name: 'Pixel', paired: true, connected: true, actions: {ring: true}};
for (const [state, status, devices, pairing, glyph] of [
    ['off', {...running, state: 'off'}, [], null, 'add-to-home-screen'],
    ['starting', {...running, state: 'checking'}, [], null, 'add-to-home-screen'],
    ['starting', {...running, state: 'starting'}, [], null, 'add-to-home-screen'],
    ['missing', {...running, state: 'missing', checks: {...checks, available: false, missing: ['andromeda-connectd']}}, [], null, 'add-to-home-screen'],
    ['conflict', {...running, conflict: {name: 'KDE Connect'}, checks: {available: false}}, [phone], null, 'mobile-off'],
    ['failed', {...running, state: 'failed', error: 'stopped'}, [], null, 'add-to-home-screen'],
    ['discover', running, [], null, 'add-to-home-screen'],
    ['discover', running, [{...phone, paired: false}], null, 'add-to-home-screen'],
    ['connected', running, [phone], null, 'phone'],
    ['disconnected', running, [{...phone, connected: false}], null, 'mobile-off'],
    ['pairing', running, [], {id: 'pixel', name: 'Pixel', key: 'ABCD'}, 'add-to-home-screen'],
]) {
    const view = phoneView({status, devices, pairing});
    assert(view.state === state && view.glyph === glyph, `${state}: state and glyph from current facts`);
}
const offline = {...phone, id: 'other', name: 'Other', connected: false};
assert(phoneView({status: running, devices: [offline, phone]}).device.id === phone.id, 'prefer a connected phone initially');
assert(phoneView({status: running, devices: [offline, phone], selectedId: 'other'}).device.id === 'other', 'explicit chooser selection');
assert(phoneView({status: running, devices: [phone], selectedId: 'gone'}).device.id === phone.id, 'removed selection falls back');
assert(phoneView({status: running, devices: []}).name === 'Phone Link', 'unpairing the last phone restores setup and tooltip');
for (const result of ['accepted', 'failed', 'cancelled']) {
    assert(pairingNotification(result, true) === null, 'open panel never duplicates pairing progress in a notification');
    const decision = pairingNotification(result, false);
    assert(result === 'cancelled' ? decision === null : decision.action === (result === 'accepted' ? 'Open' : 'Try again'),
        'closed-panel completion notification action');
}
print('Phone UI: every state, pill glyph, chooser, unpairing and notification decisions PASS');
