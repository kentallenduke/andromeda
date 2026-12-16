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
const calendarIcon = 'x-office-calendar-symbolic';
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
    equal(texts(working), {clock: '', lock: '', clockTitle: '', clockStatus: '', lockTitle: '', lockStatus: '',
        clockIcon: '', lockIcon: '', calendarTitle: `${title} · 6 min left`, calendarStatus: 'Ends at 12:36',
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
    const {clock: clockText, lock: lockText, clockTitle, clockStatus, lockTitle, lockStatus, clockIcon, lockIcon} =
        texts(state, hide, override);
    equal({clock: clockText, lock: lockText}, {clock, lock}, `clock and lock texts for ${clock}`);
    equal([clockTitle, clockStatus].filter(Boolean).join(' '), clock, `clock title and countdown labels for ${clock}`);
    equal([lockTitle, lockStatus].filter(Boolean).join(' '), lock, `lock title and countdown labels for ${lock}`);
    equal(!clockStatus === !clock && !lockStatus === !lock, true, `the countdown label carries every state for ${clock}`);
    equal([clockIcon, lockIcon], state ? [calendarIcon, calendarIcon] : ['', ''], `calendar icon for ${clock}`);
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
    clockIcon: '', lockIcon: '',
    calendarTitle: '', calendarStatus: '',
    widgetTitle: '', widgetStatus: '', widgetHeadline: '', widgetDetail: ''}, 'no winner clears all surface text');

equal(sameGlanceWinner(null, null), true, 'an empty refresh has no new winner');
equal(sameGlanceWinner(soon(2), soon(1)), true, 'a countdown change keeps the same winner');
equal(sameGlanceWinner(soon(1), current), false, 'the start changes the winning state');
equal(sameGlanceWinner(current, {...current, event: {...meeting, date: date(0), end: date(60)}}), true,
    'an equivalent source snapshot keeps the same winner');
equal(sameGlanceWinner(current, {...current, event: {...meeting, end: date(61)}}), false,
    'a rescheduled event updates the winner');

const flight = {city: 'Denver', number: 'UA 1234'};
const denver = event('Denver', 0, 130, {summary: 'Flight to Denver (UA 1234)'});
const departure = {kind: 'flight-departs', event: denver, flight};
const arrival = minutes => ({kind: 'flight-lands', event: denver, flight, minutes});
for (const [now, expected, next] of [
    [date(-180, -1), null, date(-180)],
    [date(-180), departure, date(0)],
    [date(-30), departure, date(0)],
    [date(0, -1), departure, date(0)],
    [date(0), arrival(130), date(130)],
    [date(0, 59_999), arrival(130), date(130)],
    [date(10), arrival(120), date(130)],
    [date(130, -1), arrival(1), date(130)],
    [date(130), null, null],
]) {
    const fixture = input(now, [denver]);
    equal(glanceState(fixture), expected, `flight winner at ${now.toISOString()}`);
    equal(nextGlanceChange(fixture), next, `flight edge at ${now.toISOString()}`);
}
equal(sameGlanceWinner(departure, arrival(130)), false, 'departure changes the winner for the same flight');
equal(sameGlanceWinner(arrival(130), arrival(129)), true, 'landing countdown keeps the same winner');

const invalidFlights = [{...denver, allDay: true}, {...denver, end: date(1441)}, {
    ...denver, date: new Date(2026, 11, 9), end: new Date(2026, 11, 10),
}];
equal(glanceState(input(date(-2), invalidFlights)), null, 'all-day and long flights do not qualify');
equal(nextGlanceChange(input(date(-181), invalidFlights)), null, 'invalid flights do not schedule edges');
const malformed = {...denver, summary: 'Flight to Denver'};
equal(glanceState(input(date(-2), [malformed])), {kind: 'event-soon', event: malformed, minutes: 2},
    'a malformed flight title stays an ordinary event');

const focus = {phase: 'focus', duration: 240, endTime: +date(180) * 1000};
const soonEvent = event('Soon', 20, 55);
const nowEvent = event('Now', -5, 60);
const departingFlight = {...denver, date: date(15), end: date(150)};
equal(glanceState(input(date(0), [departingFlight, soonEvent])).kind, 'event-soon', 'event soon beats departure');
equal(glanceState(input(date(0), [departingFlight], focus)).kind, 'flight-departs', 'departure beats Focus');
equal(glanceState(input(date(0), [departingFlight, nowEvent])).kind, 'flight-departs', 'departure beats event now');
equal(glanceState(input(date(0), [denver, soonEvent])).kind, 'event-soon', 'event soon beats landing');
equal(glanceState(input(date(0), [denver], focus)).kind, 'focus', 'Focus beats landing');
equal(glanceState(input(date(0), [denver, nowEvent])).kind, 'event-now', 'event now beats landing');

const laterDeparture = {kind: 'flight-departs', event: departingFlight, flight};
const earlyFlight = {...denver, date: date(-15)};
for (const [events, edge, before, after, description] of [
    [[meeting, departingFlight], date(-30), laterDeparture, soon(30), 'the meeting takes over at its 30-minute mark'],
    [[meeting, departingFlight], date(0), soon(1), laterDeparture, 'the flight returns at the meeting start'],
    [[meeting, earlyFlight], date(-15), soon(16), soon(15), 'the flight departs while the meeting stays visible'],
]) {
    const fixture = input(new Date(+edge - 1), events);
    equal([glanceState(fixture), nextGlanceChange(fixture), glanceState(input(edge, events))], [before, edge, after], description);
}

const winner = (at, events) => {
    const state = glanceState(input(at, events));
    return state && `${state.kind} ${state.event.id}`;
};
const steps = (events, expected, description) => {
    for (const [edge, before, after] of expected) {
        const last = input(new Date(+edge - 1), events);
        equal([winner(last.now, events), nextGlanceChange(last), winner(edge, events)], [before, edge, after],
            `${description} at ${edge.toISOString()}`);
    }
};
steps([denver, event('In the air', 60, 90)], [
    [date(30), 'flight-lands Denver', 'event-soon In the air'],
    [date(60), 'event-soon In the air', 'event-now In the air'],
    [date(70), 'event-now In the air', 'flight-lands Denver'],
], 'a meeting during a flight');
const lateFlight = {...denver, date: date(90), end: date(200)};
steps([event('First', 0, 30), event('Second', 30, 60), lateFlight], [
    [date(-30), 'flight-departs Denver', 'event-soon First'],
    [date(0), 'event-soon First', 'event-soon Second'],
    [date(30), 'event-soon Second', 'flight-departs Denver'],
], 'back-to-back meetings before a flight');
const allDayEvents = [{...event('Holiday', 10, 60), allDay: true}, {...event('Birthday', 0, 1),
    date: new Date(2026, 11, 9), end: new Date(2026, 11, 10)}];
equal(winner(date(0), [...allDayEvents, departingFlight]), 'flight-departs Denver', 'an all-day event never hides a flight');
equal(nextGlanceChange(input(date(0), [...allDayEvents, departingFlight])), date(15), 'an all-day event adds no wake-up');

const connection = event('Seattle', 150, 280, {summary: 'Flight to Seattle (AS 124)'});
equal(glanceState(input(date(-1), [connection, denver])).event, denver, 'earliest departure wins');
equal(glanceState(input(date(129), [connection, denver])), arrival(1), 'a flight in the air suppresses a later departure');
equal(nextGlanceChange(input(date(129), [connection, denver])), date(130), 'landing wakes a suppressed departure');
equal(glanceState(input(date(130), [connection, denver])),
    {kind: 'flight-departs', event: connection, flight: {city: 'Seattle', number: 'AS 124'}},
    'the connection wins as the first flight lands');
equal(nextGlanceChange(input(date(130), [connection, denver])), date(150), 'the connection wakes at departure');
equal(glanceState(input(date(16), [departingFlight, denver])), arrival(114), 'earliest start wins with overlapping flights');
const closeSoon = event('Near landing', 135, 180);
const closeNow = event('At landing', 125, 150);
for (const [events, phase, winner, afterLanding] of [
    [[denver, connection], focus, 'focus', connection],
    [[denver, connection, closeSoon], null, 'event-soon', closeSoon],
    [[denver, connection, closeNow], null, 'event-now', connection],
]) {
    const fixture = input(date(129), events, phase);
    equal(glanceState(fixture).kind, winner, `${winner} hides the first flight before landing`);
    equal(nextGlanceChange(fixture), date(130), `landing still wakes the source behind ${winner}`);
    equal(glanceState(input(date(130), events, phase)).event, afterLanding, `winner after landing with ${winner} active`);
}
equal(nextGlanceChange(input(date(-181), [event('Soon before flight', -170, -160), denver])), date(-180),
    'the three-hour edge wakes the source behind event soon');
equal(nextGlanceChange(input(date(-1), [denver, soonEvent], focus)), date(0), 'departure wakes with multiple contenders');
const earlierFlight = {...denver, date: date(-30)};
equal(nextGlanceChange(input(date(-1), [earlierFlight, departingFlight], focus)), date(15),
    'a suppressed departure wakes behind Focus');

for (const [state, clockStatus, lockStatus, redactedClock, redactedLock, numberLine, icon] of [
    [departure, '· departs 12:30', 'departs 12:30', 'at 12:30', 'Event at 12:30',
        'UA 1234 · Departs 12:30', 'andromeda-flight-takeoff-symbolic'],
    [arrival(130), '· lands in 2 hr 10 min', 'lands in 2 hr 10 min', 'until 14:40', 'Event until 14:40',
        'UA 1234 · Lands in 2 hr 10 min', 'andromeda-flight-land-symbolic'],
]) {
    const title = 'Flight to Denver';
    const status = state === departure ? '12:30' : '2h 10m left';
    const accessibleStatus = state === departure ? 'Departs 12:30' : 'Lands in 2 hr 10 min';
    for (const [hideClock, hideLock] of [[false, false], [true, true], [false, true], [true, false]]) {
        equal(texts(state, hideClock, hideLock), {
            clock: hideClock ? redactedClock : `Denver ${clockStatus}`,
            lock: hideLock ? redactedLock : `${title} ${lockStatus}`,
            clockTitle: hideClock ? '' : 'Denver', clockStatus: hideClock ? redactedClock : clockStatus,
            lockTitle: hideLock ? '' : title, lockStatus: hideLock ? redactedLock : lockStatus,
            clockIcon: hideClock ? calendarIcon : icon, lockIcon: hideLock ? calendarIcon : icon, flightIcon: icon,
            calendarTitle: title, calendarStatus: numberLine,
            widgetTitle: title, widgetStatus: status, widgetAccessibleStatus: accessibleStatus,
            widgetHeadline: title, widgetDetail: numberLine,
        }, `${state.kind} texts and icons with clock privacy ${hideClock} and lock privacy ${hideLock}`);
    }
}
for (const [minutes, status, left] of [
    [45, '45 min left', '45 min'],
    [60, '1h left', '1 hr'],
    [61, '1h 1m left', '1 hr 1 min'],
    [120, '2h left', '2 hr'],
    [130, '2h 10m left', '2 hr 10 min'],
]) {
    const {widgetStatus, widgetAccessibleStatus} = texts(arrival(minutes));
    equal(widgetStatus, status, `landing duration of ${minutes} minutes`);
    equal(widgetAccessibleStatus, `Lands in ${left}`, `accessible landing duration of ${minutes} minutes`);
}

print(`glance-test: ${checks} checks passed`);
