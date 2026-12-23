import {glancePhoneEvents, lowGlancePhone, PHONE_EVENT_LEAD} from '../lib/phoneGlance.js';

let checks = 0;
function equal(actual, expected, message) {
    if (JSON.stringify(actual) !== JSON.stringify(expected))
        throw new Error(`${message}: ${JSON.stringify(actual)}`);
    checks++;
}

const phone = (id, level, extra = {}, charging = false) => ({
    id, type: 'phone', paired: true, connected: true, battery: {level, charging}, ...extra,
});
const eligible = lowGlancePhone([phone('eligible', 20), phone('charging', 4, {}, true), phone('off', 1, {connected: false}),
    phone('unpaired', 1, {paired: false}), phone('unknown', -1), phone('tablet', 1, {type: 'tablet'})]);
equal(eligible, {id: 'eligible', level: 20}, 'only paired, connected, discharging phones with a known low battery');
equal(lowGlancePhone([phone('full', 21), phone('missing', 0, {battery: null})]), null, 'no low battery');
equal(lowGlancePhone([phone('first', 9), phone('low', 0)]), {id: 'low', level: 0}, 'lowest battery wins');
const start = +new Date(2026, 11, 23, 12);
const event = (id, offset, allDay = false) => ({id, date: new Date(start + offset), end: new Date(start + offset + 900_000), allDay});
const first = event('address', 0);
const second = event('second', 60_000);
const free = event('no details', -600_000);
const room = event('room', -120_000);
const allDay = event('all day', 0, true);
const events = [second, free, room, allDay, first];
const details = new Map([[first.id, {address: true}], [second.id, {address: true}], [room.id, {place: 'Room 12'}],
    [allDay.id, {address: true}]]);
const show = now => glancePhoneEvents(eligible, events, details, now, (begin, end) => begin <= now && now < end);
equal(show(start - PHONE_EVENT_LEAD - 1), [], 'before the two-hour edge');
equal(show(start - PHONE_EVENT_LEAD).map(state => [state.event.id, state.minutes]), [['address', 120]], 'at the edge');
equal(show(start - 1).map(state => [state.event.id, state.minutes]), [['address', 1], ['second', 2]], 'soonest address first');
equal(show(start).map(state => state.event.id), ['second'], 'event start ends the warning');
equal(show(start + 60_000), [], 'no qualifying event left');
print(`phone-glance-test: ${checks} checks passed`);
