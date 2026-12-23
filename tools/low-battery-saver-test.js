// Run with: gjs -m tools/low-battery-saver-test.js
import {lowBatterySaverState} from '../lib/lowBatterySaver.js';

const lowBatteryHold = {Profile: 'power-saver', ApplicationId: 'org.gnome.SettingsDaemon.Power', Reason: 'Low battery'};
const otherHold = {...lowBatteryHold, ApplicationId: 'org.example.App'};

function scenario() {
    const state = {profile: 'balanced', holds: [], onBattery: true, restore: ''};
    let chosen = null;
    return (message, changes, expectedChosen, expectedRestore, due = false) => {
        Object.assign(state, changes);
        const next = lowBatterySaverState(state, chosen);
        const expected = {chosen: expectedChosen, restore: expectedRestore, due};
        if (next.chosen !== expectedChosen || next.restore !== expectedRestore || next.due !== due)
            throw new Error(`${message}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(next)}`);
        chosen = next.chosen;
        state.restore = next.restore;
    };
}

for (const profile of ['balanced', 'performance']) {
    const update = scenario();
    update('remember chosen profile', {profile}, profile, '');
    update('hold arrives before profile change', {holds: [lowBatteryHold]}, profile, profile);
    update('hold activates Power Saver', {profile: 'power-saver'}, profile, profile);
    update('hold drops while Power Saver stays on', {holds: []}, profile, profile);
    update('second hold keeps saved value', {holds: [lowBatteryHold]}, profile, profile);
    update('hold drops again', {holds: []}, profile, profile);
    update('charger starts restore wait', {onBattery: false}, profile, profile, true);
    update('unplugging cancels wait', {onBattery: true}, profile, profile);
    update('reconnecting starts a fresh wait', {onBattery: false}, profile, profile, true);
    update('restored profile leaves no pending work', {profile, restore: ''}, profile, '');
}

{
    const update = scenario();
    update('start in Balanced', {}, 'balanced', '');
    update('Power Saver is held', {holds: [lowBatteryHold], profile: 'power-saver'}, 'balanced', 'balanced');
    update('charger connects during hold', {onBattery: false}, 'balanced', 'balanced');
    update('normal release can initially look stuck', {holds: []}, 'balanced', 'balanced', true);
    update('normal release clears marker without a write', {profile: 'balanced'}, 'balanced', '');
}

{
    const update = scenario();
    update('user selects Power Saver', {profile: 'power-saver'}, 'power-saver', '');
    update('low battery holds the same profile', {holds: [lowBatteryHold]}, 'power-saver', '');
    update('charger leaves user Power Saver on', {holds: [], onBattery: false}, 'power-saver', '');
}

for (const onBattery of [true, false]) {
    const update = scenario();
    update('start in Balanced', {}, 'balanced', '');
    update('enter hold', {holds: [lowBatteryHold], profile: 'power-saver'}, 'balanced', 'balanced');
    update('user pick drops the hold first', {holds: [], onBattery}, 'balanced', 'balanced', !onBattery);
    update('user picks Performance', {profile: 'performance'}, 'performance', '');
    update('user pick survives charging', {onBattery: false}, 'performance', '');
}

{
    const update = scenario();
    update('restart with saved profile and charger', {profile: 'power-saver', restore: 'performance', onBattery: false},
        null, 'performance', true);
    update('a new hold cancels the wait and keeps the saved profile', {holds: [lowBatteryHold]}, null, 'performance');
    update('dropping the hold restarts the wait', {holds: []}, null, 'performance', true);
}

{
    const update = scenario();
    update('start in Balanced', {}, 'balanced', '');
    update('another application holds Power Saver', {holds: [otherHold], profile: 'power-saver'}, 'balanced', '');
    update('another application cannot trigger restore', {holds: [], onBattery: false}, 'power-saver', '');
    scenario()('unknown chosen profile cannot be saved', {holds: [lowBatteryHold], profile: 'power-saver'}, null, '');
}

for (const key of ['profile', 'holds', 'onBattery', 'restore']) {
    for (const value of [undefined, null]) {
        const update = scenario();
        update('remember chosen mode before properties become unknown', {}, 'balanced', '');
        update(`unknown ${key} (${value}) leaves state alone`, {profile: 'performance', restore: 'balanced', [key]: value},
            'balanced', key === 'restore' ? value : 'balanced');
    }
}

print('Low-battery Power Saver state PASS');
