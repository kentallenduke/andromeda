// No display, Shell or session bus: gjs -m tools/glance-test.js
import {glanceState, glanceTexts, nextGlanceChange, sameGlanceWinner} from '../lib/glance.js';

const minute = 60_000;
const start = +new Date(2026, 11, 9, 12, 30);
const date = (minutes, ms = 0) => new Date(start + minutes * minute + ms);
const event = (id, begin, end, extra = {}) => ({id, date: date(begin), end: date(end), summary: id, ...extra});
const meeting = event('Design review', 0, 60);
const input = (now, events = [meeting], focus = null) => ({now, events, focus});
const soon = minutes => ({kind: 'event-soon', event: meeting, minutes});
const current = {kind: 'event-now', event: meeting};
const formatTime = value => `${value.getHours()}:${String(value.getMinutes()).padStart(2, '0')}`;
const texts = (state, hideDetails = false, hideLockDetails = hideDetails) =>
    glanceTexts(state, {hideDetails, hideLockDetails, formatTime});
let checks = 0;

function equal(actual, expected, description) {
    if (JSON.stringify(actual) !== JSON.stringify(expected))
        throw new Error(`${description}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    checks++;
}

for (const [now, expected, next] of [
    [date(-30, -1), null, date(-30)],
    [date(-30), soon(30), date(0)],
    [date(-30, 50_000), soon(30), date(0)],
    [date(-29), soon(29), date(0)],
    [date(0, -1), soon(1), date(0)],
    [date(0), current, date(10)],
    [date(10, -1), current, date(10)],
    [date(10), null, null],
]) {
    equal(glanceState(input(now)), expected, `winner at ${now.toISOString()}`);
    equal(nextGlanceChange(input(now)), next, `next change at ${now.toISOString()}`);
}

const short = event('Short meeting', 0, 4);
equal(nextGlanceChange(input(date(0), [short])), date(4), 'event end caps the now window');
equal(glanceState(input(date(4), [short])), null, 'event end is exclusive');
const skipped = [event('All day', 0, 60, {allDay: true}), event('Over 24 hours', 0, 1441), {
    id: 'Midnight to midnight', date: new Date(2026, 11, 9), end: new Date(2026, 11, 10),
}];
equal(glanceState(input(date(-10), skipped)), null, 'all-day and long events are skipped');
equal(nextGlanceChange(input(date(-60), skipped)), null, 'skipped events never wake the source');
const fullDay = event('Timed exactly 24 hours', 0, 1440);
equal(glanceState(input(date(0), [fullDay])).event, fullDay, 'a timed event exactly 24 hours long qualifies');

const earlier = event('Earlier', -2, 45);
const later = event('Later', 3, 30);
equal(glanceState(input(date(-10), [meeting, earlier, later])).event, earlier, 'the earliest soon event wins');
equal(glanceState(input(date(2), [meeting, earlier])).event, earlier, 'the earliest current event wins');
equal(glanceState(input(date(2), [earlier, later])).event, later, 'a later soon event beats an earlier current event');
const distant = event('Distant', 35, 60);
equal(nextGlanceChange(input(date(0), [meeting, distant])), date(5), 'a soon window interrupts a current event');
equal(glanceState(input(date(5), [meeting, distant])), {kind: 'event-soon', event: distant, minutes: 30},
    'the soon event wins at the interrupting edge');

for (const phase of ['focus', 'short', 'long']) {
    const focus = {phase, duration: 20, endTime: +date(6) * 1000};
    const working = {kind: 'focus', phase, endTime: focus.endTime, duration: 20, fraction: 0.3, minutes: 6};
    equal(glanceState(input(date(-1), [meeting], focus)), soon(1), 'soon beats Focus');
    equal(glanceState(input(date(0), [meeting], focus)), working, `${phase} beats now and reports its fraction`);
    equal(glanceState(input(date(-100), [], focus)).fraction, 1, `${phase} fraction caps at one`);
    equal(glanceState(input(date(6), [meeting], focus)), current, `${phase} expires at its deadline`);
    equal(glanceState(input(date(0), [meeting], {...focus, duration: 0})), current, 'zero duration means no session');
    equal(nextGlanceChange(input(date(0), [meeting], focus)), date(6), 'Focus expiry wakes the source');
    equal(nextGlanceChange(input(date(0), [meeting, distant], focus)), date(5), 'a soon event interrupts Focus');
    const title = phase === 'focus' ? 'Focus' : 'Break';
    equal(texts(working), {clock: '', lock: '', clockTitle: '', clockStatus: '', lockTitle: '', lockStatus: '', calendarTitle: `${title} · 6 min left`, calendarStatus: 'Ends at 12:36',
        widgetTitle: 'Focus', widgetStatus: '6 min left', widgetHeadline: 'Focus · 6 min left', widgetDetail: 'Ends at 12:36'},
    `${phase} renders Focus on the Day view and widget only`);
    const beforeTick = glanceState(input(date(0, 59_999), [], focus));
    const afterTick = glanceState(input(date(1), [], focus));
    equal(texts(beforeTick), texts(working), `${phase} text stays stable within the minute`);
    equal(sameGlanceWinner(beforeTick, afterTick), true, 'Focus minute changes keep the same winner');
    equal(texts(afterTick).widgetStatus, '5 min left', 'Focus text changes at the minute boundary');
}
equal(nextGlanceChange(input(date(0), [], {phase: 'focus', duration: 5, endTime: start * 1000 + 1})), date(0, 1),
    'a microsecond deadline rounds up to the next representable Date');

const blank = {...meeting, summary: ''};
for (const [state, hide, override, clock, lock] of [
    [soon(12), false, false, 'Design review · in 12 min', 'Design review in 12 min'],
    [soon(12), true, true, 'in 12 min', 'Event in 12 min'],
    [soon(12), false, true, 'Design review · in 12 min', 'Event in 12 min'],
    [current, false, false, 'Design review · now', 'Design review now'],
    [current, true, true, 'now', 'Event now'],
    [current, false, true, 'Design review · now', 'Event now'],
    [{...soon(1), event: blank}, false, false, 'Event · in 1 min', 'Event in 1 min'],
    [{...current, event: blank}, false, false, 'Event · now', 'Event now'],
    [null, false, false, '', ''],
]) {
    const {clock: clockText, lock: lockText, clockTitle, clockStatus, lockTitle, lockStatus} = texts(state, hide, override);
    equal({clock: clockText, lock: lockText}, {clock, lock}, `clock and lock texts for ${clock}`);
    equal([clockTitle, clockStatus].filter(Boolean).join(' '), clock, `clock title and countdown labels for ${clock}`);
    equal([lockTitle, lockStatus].filter(Boolean).join(' '), lock, `lock title and countdown labels for ${lock}`);
    equal(!clockStatus === !clock && !lockStatus === !lock, true, `the countdown label carries every state for ${clock}`);
}

for (const [state, title, status, headline, calendarStatus] of [
    [soon(12), 'Design review', 'In 12 min', 'Design review in 12 min', 'In 12 min · 12:30'],
    [current, 'Design review', 'Now', 'Design review now', 'Now · until 13:30'],
    [{...soon(1), event: blank}, 'Event', 'In 1 min', 'Event in 1 min', 'In 1 min · 12:30'],
]) {
    for (const hide of [false, true]) {
        const {calendarTitle, calendarStatus: calendarLine, widgetTitle, widgetStatus, widgetHeadline, widgetDetail} =
            texts(state, hide);
        equal([calendarTitle, calendarLine, widgetTitle, widgetStatus, widgetHeadline, widgetDetail],
            [title, calendarStatus, title, status, headline, '12:30 – 13:30'], `event card and widget text for ${headline}`);
    }
}
equal(texts(null), {clock: '', lock: '', clockTitle: '', clockStatus: '', lockTitle: '', lockStatus: '',
    calendarTitle: '', calendarStatus: '',
    widgetTitle: '', widgetStatus: '', widgetHeadline: '', widgetDetail: ''}, 'no winner clears all surface text');

equal(sameGlanceWinner(null, null), true, 'an empty refresh has no new winner');
equal(sameGlanceWinner(soon(2), soon(1)), true, 'a countdown change keeps the same winner');
equal(sameGlanceWinner(soon(1), current), false, 'the start changes the winning state');
equal(sameGlanceWinner(current, {...current, event: {...meeting, date: date(0), end: date(60)}}), true,
    'an equivalent source snapshot keeps the same winner');
equal(sameGlanceWinner(current, {...current, event: {...meeting, end: date(61)}}), false,
    'a rescheduled event updates the winner');

print(`glance-test: ${checks} checks passed`);
