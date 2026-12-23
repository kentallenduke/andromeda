import GLib from 'gi://GLib';
import {glanceCanOpen, glanceCandidates, glanceDismissExpiry, glanceDismissKey, glanceEvent, glanceFooterEvent, glancePick,
    glanceStateTexts, nextGlanceEdge} from '../lib/glance.js';

GLib.setenv('TZ', 'America/New_York', true);

const minute = 60_000;
const noon = new Date(2026, 11, 23, 12);
const at = (minutes, ms = 0) => new Date(+noon + minutes * minute + ms);
const event = (id, start, end, extra = {}) => ({id, summary: id, date: at(start), end: at(end), ...extra});
const flight = (id, start, end) => event(id, start, end, {summary: 'Flight to Denver (UA 1234)'});
const formatTime = value => `${value.getHours()}:${String(value.getMinutes()).padStart(2, '0')}`;
const texts = (state, hideDetails = false, hideLockDetails = hideDetails) =>
    glanceStateTexts(state, {hideDetails, hideLockDetails, formatTime});
const calendarIcon = 'x-office-calendar-symbolic';
const takeoffIcon = 'andromeda-flight-takeoff-symbolic';
const landIcon = 'andromeda-flight-land-symbolic';
let checks = 0;

function equal(actual, expected, description) {
    if (JSON.stringify(actual) !== JSON.stringify(expected))
        throw new Error(`${description}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    checks++;
}

function checkWindow(input, edge, before, after, description) {
    const previous = {...input, now: new Date(+edge - 1)};
    const winner = args => glancePick(args).primary?.kind ?? null;
    equal([winner(previous), nextGlanceEdge(previous), winner({...input, now: edge})],
        [before, edge, after], description);
}

const first = event('First', 0, 60);
const room = event('Room', 120, 170);
const remote = event('Remote', 210, 239);
const address = event('At Oak Street', 300, 360);
const details = new Map([
    [first.id, {link: 'https://zoom.us/j/1', place: ''}],
    [room.id, {link: 'https://zoom.us/j/1', place: 'Room 4B'}],
    [remote.id, {link: 'https://zoom.us/j/1', place: ''}],
    [address.id, {address: true, place: '214 Oak St'}],
]);
const agenda = {events: [address, remote, room, first], details};
for (const [offset, before, after] of [
    [-60, null, 'event-ahead'], [-30, 'event-ahead', 'event-soon'], [0, 'event-soon', 'event-now'],
    [10, 'event-now', null], [50, null, 'event-ending'], [60, 'event-ending', null],
    [90, null, 'event-soon'], [200, null, 'event-soon'], [240, null, 'event-ahead'],
    [270, 'event-ahead', 'event-soon'], [300, 'event-soon', 'event-now'],
])
    checkWindow(agenda, at(offset), before, after, `normal event edge at ${offset}`);

const short = event('Short', 0, 4);
checkWindow({events: [short]}, at(4), 'event-now', null, 'a short event ends its now state early');
const almost = event('Almost 30 minutes', 0, 29);
equal(glanceCandidates({events: [almost], now: at(20)}), [], 'events shorter than 30 minutes have no ending state');
const exact = event('Exactly 30 minutes', 0, 30);
checkWindow({events: [exact]}, at(20), null, 'event-ending', 'a 30-minute event has a last ten minutes');
const unknown = {events: [first, remote]};
checkWindow(unknown, at(180), null, 'event-soon', 'details missing uses 30 minutes for a later event');
equal(glancePick({...agenda, now: at(185)}).primary, null, 'details arrival can shrink a remote event lead');

const skipped = [
    event('Holiday', -5, 50, {allDay: true}),
    event('Long', -5, 1450),
    flight('All-day flight', 5, 50),
];
skipped[2].allDay = true;
equal(glanceCandidates({events: skipped, now: noon}), [], 'all-day and over-24-hour events are excluded');
equal(nextGlanceEdge({events: skipped, now: noon}), null, 'excluded events have no edges');
equal(glancePick({events: [], now: noon}), {primary: null, secondary: null, clock: null, lock: null, lockSecond: null}, 'empty picks');

const departure = flight('Departure', 180, 240);
const boardingDetails = new Map([[departure.id, {boarding: {time: '14:10', gate: 'B12', seat: '14C', group: '3'}}]]);
const trip = {events: [departure], details: boardingDetails};
for (const [offset, before, after] of [
    [-720, null, 'flight-today'], [0, 'flight-today', 'flight-departs'],
    [60, 'flight-departs', 'flight-departs'], [115, 'flight-departs', 'boarding'],
    [130, 'boarding', 'boarding'], [180, 'boarding', 'flight-lands'], [240, 'flight-lands', null],
]) {
    if (offset === -720) {
        const previous = {...trip, now: at(offset, -1)};
        equal([glancePick(previous).primary.kind, nextGlanceEdge(previous)], ['tomorrow', at(offset)],
            'the prior evening gives way to flight day at midnight');
        equal(glancePick({...trip, now: at(offset)}).primary.kind, after, 'flight day starts at midnight');
    } else {
        checkWindow(trip, at(offset), before, after, `flight edge at ${offset}`);
    }
}
equal(glancePick({...trip, now: at(-719)}).clock.clock, 'beside', 'flight day keeps weather on the clock before 5 AM');
equal(glancePick({...trip, now: at(-719)}).lock.lock, 'beside', 'flight day keeps weather on the lock screen');
const estimate = {events: [departure], now: at(145)};
equal(glancePick(estimate).primary.kind, 'flight-departs', 'an estimated boarding time never starts boarding');
const estimateText = texts(glancePick(estimate).primary);
equal([estimateText.calendarStatus, estimateText.widgetHeadline, estimateText.widgetDetail],
    ['UA 1234 · Departs 15:00', 'Flight to Denver at 15:00', 'UA 1234 · Boards about 14:20'],
    'only the large widget detail shows an estimate');
equal(texts(glancePick(estimate).primary).clockStatus, '· departs 15:00', 'no estimate on the clock');
const veryEarly = flight('Early', -610, -525);
equal(glancePick({events: [veryEarly], now: at(-720)}).clock.kind, 'flight-departs',
    'a pre-dawn flight already within three hours uses the departure stage');

const landing = flight('In the air', -35, 5);
const connection = {events: [landing, departure], details: boardingDetails};
equal(glanceCandidates({...connection, now: at(4)}).map(({kind}) => kind), ['flight-lands'],
    'a flight in the air blocks a connecting departure');
checkWindow(connection, at(5), 'flight-lands', 'flight-departs', 'landing unblocks the connection');
const boardingConnection = flight('Connecting', 45, 200);
const connectEarly = {events: [landing, boardingConnection],
    details: new Map([[boardingConnection.id, {boarding: {time: '12:15'}}]])};
checkWindow(connectEarly, at(5), 'flight-lands', 'boarding', 'landing can unblock boarding directly');

const focus = {phase: 'focus', duration: 25, endTime: +at(8) * 1000};
const soon = event('Soon', 15, 40);
const current = event('Current', -5, 40);
const ending = event('Ending', -60, 4);
const later = event('Farther out', 50, 90);
const laterDetails = new Map([...boardingDetails, [later.id, {address: true, place: '214 Oak St'}]]);
const weather = {wetNow: false, hours: [{time: at(0), wet: ''}, {time: at(60), wet: 'rain'}, {time: at(120), wet: ''}]};
const morningFlight = flight('Afternoon', 240, 300);
const beforeDeparture = flight('Boards soon', 60, 180);
const boardSoon = new Map([[beforeDeparture.id, {boarding: {time: '12:10'}}]]);
const priority = (events, extra = {}) => glanceCandidates({events, now: noon, ...extra}).map(({kind}) => kind);
equal(priority([beforeDeparture, soon, departure, current, ending, later, morningFlight],
    {details: new Map([...laterDetails, ...boardSoon]), focus, weather}),
['boarding', 'event-soon', 'flight-departs', 'focus', 'event-now', 'event-ending', 'event-ahead', 'weather', 'flight-today'],
'all simultaneously eligible predeparture, meeting, Focus and weather ranks');
equal(priority([landing, ending, later], {details: laterDetails}), ['event-ending', 'flight-lands', 'event-ahead'],
    'ending and ahead flank landing in the order');
equal(priority([event('Later soon', 18, 40), soon]), ['event-soon', 'event-soon'], 'all same-kind candidates are included');
equal(glancePick({events: [event('Later soon', 18, 40), soon], now: noon}).primary.event, soon,
    'the earliest start wins within one rank');
equal(glancePick({events: [soon, {...soon}, ending], now: noon}).secondary.event, ending,
    'the secondary candidate must concern another event');
const split = glancePick({events: [current, landing], focus, now: noon});
equal([split.primary.kind, split.secondary.kind, split.clock.kind, split.lock.kind],
    ['focus', 'event-now', 'event-now', 'event-now'], 'Focus yields the private surfaces to the next allowed state');
checkWindow({events: [current], focus}, at(8), 'focus', null, 'Focus deadline ends its window');
equal(nextGlanceEdge({events: [], focus: {...focus, endTime: +noon * 1000 + 1}, now: noon}), at(0, 1),
    'microsecond deadlines round up');

const early = event('Breakfast', 1170, 1200);
const tomorrowFlight = flight('Tomorrow flight', 1260, 1440);
const eveningEvent = event('Evening', 355, 400);
const tomorrow = {events: [tomorrowFlight, early]};
checkWindow(tomorrow, at(360), null, 'tomorrow', 'tomorrow is eligible at 6 PM');
checkWindow({events: [early, eveningEvent]}, at(400), 'event-ending', 'tomorrow', 'tomorrow waits until today finishes');
checkWindow({events: [early]}, at(720), 'tomorrow', null, 'tomorrow expires at local midnight');
const earlyPick = glancePick({...tomorrow, now: at(360)});
equal([earlyPick.secondary, earlyPick.clock.clock, earlyPick.lock.lock, earlyPick.primary.event],
    [null, 'replace', 'beside', early], 'an early tomorrow event replaces clock weather and uses a lock second line');
const late = event('At eight', 1200, 1230);
equal(glancePick({events: [late], now: at(360)}).clock, null, '8 AM is outside the early clock window');
equal(glancePick({events: [late, eveningEvent], now: at(360)}).primary.kind, 'event-now', 'today is still in progress');
equal(glancePick({events: [morningFlight, early], now: at(15)}).primary.kind, 'flight-today',
    'a remaining flight today excludes tomorrow');
equal(glanceCandidates({...tomorrow, now: at(360), weather: {wetNow: false, hours: [
    {time: at(360), wet: ''}, {time: at(420), wet: 'storm'},
]}}).map(({kind}) => kind), ['weather', 'tomorrow'], 'weather ranks before the evening preview');
const afterMidnight = event('After midnight', 735, 760);
checkWindow({events: [afterMidnight]}, at(705), 'event-ahead', 'event-soon',
    'a first event just after midnight keeps its pre-midnight lead');
equal(nextGlanceEdge({events: [early], now: at(359), dismissed: new Set([glanceDismissKey(earlyPick.primary)])}),
    at(360), 'the evening preview edge is still scheduled after dismissal');

const stateAt = (input, offset) => glancePick({...input, now: at(offset)}).primary;
const hiddenTrip = new Set([glanceDismissKey(stateAt(trip, -1))]);
const dismissedTrip = {...trip, dismissed: hiddenTrip};
equal(stateAt(dismissedTrip, -1), null, 'dismissal hides the flight-day stage on each surface');
checkWindow(dismissedTrip, at(0), null, 'flight-departs', 'departure shows after flight-day dismissal');
hiddenTrip.add(glanceDismissKey(stateAt(trip, 0)));
checkWindow(dismissedTrip, at(60), null, null, 'dismissed departure still reports a text edge');
checkWindow(dismissedTrip, at(115), null, 'boarding', 'boarding returns after departure dismissal');
const dismissedMeeting = new Set([glanceDismissKey(stateAt(agenda, -30))]);
equal(stateAt({...agenda, dismissed: dismissedMeeting}, 0), null, 'ordinary event stages share one dismissal key');
equal(stateAt({events: [{...first, summary: 'Renamed'}], dismissed: dismissedMeeting}, 0), null,
    'a title change preserves dismissal');
equal(stateAt({events: [{...first, end: at(61)}], dismissed: dismissedMeeting}, 0).kind, 'event-now',
    'changing the end restores the event');
equal(stateAt({events: [{...first, date: at(-1)}], dismissed: dismissedMeeting}, 0).kind, 'event-now',
    'changing the start restores the event');
equal(stateAt({...tomorrow, dismissed: new Set([glanceDismissKey(earlyPick.primary)])}, 360).event, tomorrowFlight,
    'dismissing the first tomorrow event advances to the next event');
const rain = glancePick({events: [], now: noon, weather}).primary;
equal(glancePick({events: [], now: noon, weather, dismissed: key => key === glanceDismissKey(rain)}).primary,
    null, 'dismiss the forecast spell through the source key predicate');
equal(glanceDismissKey(split.primary), null, 'Focus has no dismissal key');

function labels(state, privateDetails) {
    const result = texts(state, privateDetails);
    return [result.clockTitle, result.clockPlace, result.clockStatus, result.clockIcon,
        result.lockTitle, result.lockPlace, result.lockStatus, result.lockIcon];
}
const roomSoon = stateAt(agenda, 100);
equal(labels(roomSoon, false), ['Room', 'Room 4B', '· in 20 min', calendarIcon,
    'Room', 'Room 4B', 'in 20 min', calendarIcon], 'room place uses its own label on both badges');
equal(labels(roomSoon, true), ['', '', 'in 20 min', calendarIcon, '', '', 'Event in 20 min', calendarIcon],
    'hide both copies of the event place');
equal(texts(roomSoon, false, true).lockPlace, '', 'lock notifications can redact the lock independently');
equal(texts(roomSoon, true).calendarTitle, 'Room', 'calendar retains the event title');
equal(texts(roomSoon, true).widgetTitle, 'Room', 'widget retains the event title');
equal([texts(roomSoon).calendarStatus, texts(roomSoon).widgetDetail, texts(roomSoon).widgetStatus],
    ['In 20 min · Room 4B', 'Room 4B · 14:00 – 14:50', 'In 20 min'], 'place stays out of the small widget status');
equal(texts(stateAt(agenda, -60)).clockStatus, '· at 12:00', 'non-address ahead text is a clock time');
equal(texts(stateAt(agenda, 240)).clockStatus, '· in 60 min', 'address ahead text counts down');
equal(texts(stateAt(agenda, 270 - 1)).calendarIcon, '', 'ordinary event card leads keep their accent bar');
equal(stateAt(agenda, -30).minutes, 30, 'the countdown includes the exact lead edge');
equal(glancePick({...agenda, now: at(-30, 50_000)}).primary.minutes, 30, 'countdown rounds a partial minute up');
equal(texts(stateAt(agenda, 55)).widgetHeadline, 'First · ends in 5 min', 'meeting closeout');
const nextMeeting = event('Next meeting', 69, 100);
const nextDetails = new Map([[nextMeeting.id, {place: 'Room 3', link: 'https://zoom.us/j/1'}]]);
const handoffInput = {events: [first, nextMeeting],
    details: new Map([[nextMeeting.id, {link: 'https://zoom.us/j/1'}]]), now: at(55)};
const handoffPick = glancePick(handoffInput);
const handoff = glanceCandidates({...handoffInput, details: nextDetails}).find(state => state.next === nextMeeting);
equal(labels(handoff, false), ['Next meeting', 'Room 3', '· next at 13:09', calendarIcon,
    'Next meeting', 'Room 3', 'next at 13:09', calendarIcon], 'handoff includes the following meeting and place');
equal(labels(handoff, true), ['', '', 'at 13:09', calendarIcon, '', '', 'Event at 13:09', calendarIcon],
    'hide the handoff title and place');
equal([texts(handoff).widgetStatus, texts(handoff).widgetAccessibleStatus, texts(handoff).secondaryTitle],
    ['13:09', 'Next at 13:09', 'Next meeting'], 'a handoff keeps its full meaning and fits on the pill');
equal([handoffPick.secondary, handoffPick.lockSecond].map(state =>
    [glanceEvent(state).id, texts(state).secondaryDetail]), [[first.id, 'Ends in 5 min'], [first.id, 'Ends in 5 min']],
'the second line on the card, widget and lock names the running meeting');
const soonPick = glancePick({...handoffInput, now: at(59)});
equal([soonPick.primary, soonPick.secondary, soonPick.lockSecond].map(state => glanceEvent(state).id),
    [nextMeeting.id, first.id, first.id], 'the handoff yields its duplicate second line to the running meeting');
const footerEvents = [nextMeeting, event('Other in the footer', 110, 150)];
equal(glanceFooterEvent(footerEvents, {...handoffPick, state: handoff, now: at(55)}, at(55), () => false),
    footerEvents[1], 'the extra footer event skips the handoff’s displayed event');
equal(glanceFooterEvent(footerEvents, {state: null, secondary: null, now: at(56)}, at(55), () => false),
    null, 'a fresh snapshot with no state has no Glance footer after remapping');
const handoffDismissed = glancePick({...handoffInput, dismissed: new Set([glanceDismissKey(handoff)])});
equal([glanceEvent(handoffDismissed.primary).id, texts(handoffDismissed.primary).widgetStatus,
    glanceDismissExpiry(handoff)], [first.id, 'Ends in 5 min', +nextMeeting.end / 1000],
'the handoff dismisses the displayed meeting until its own end');
const nextFlight = flight('Next flight', 69, 180);
for (const [kind, details] of [['flight-departs', new Map()],
    ['boarding', new Map([[nextFlight.id, {boarding: {time: '12:59'}}]])]]) {
    const input = {...handoffInput, events: [first, nextFlight], details};
    const candidates = glanceCandidates(input);
    const flightHandoff = candidates.find(state => state.next === nextFlight);
    equal(glanceDismissKey(flightHandoff), glanceDismissKey(candidates.find(state => state.kind === kind)),
        `the handoff uses the flight’s ${kind} stage key`);
    equal(glanceEvent(glancePick({...input, dismissed: new Set([glanceDismissKey(flightHandoff)])}).primary),
        first, `dismissing the ${kind} handoff reveals the running meeting`);
}
const overlap = stateAt({events: [first, event('Overlap', 55, 95)]}, 50);
equal(texts(overlap).calendarStatus, 'Overlaps at 12:55', 'overlap replaces the countdown');
equal(texts(overlap, true).clockStatus, 'at 12:55', 'overlap privacy keeps the time');
const overlapInput = {events: [event('Running', -10, 31), event('Starting', 20, 40)]};
equal(glancePick({...overlapInput, now: at(-10, -1)}).primary.overlap, false, 'a future event is not running yet');
equal(glanceCandidates({...overlapInput, now: at(-10)}).find(state => state.event.id === 'Starting').overlap,
    true, 'an overlap takes effect when the other event starts');
equal(texts(split.primary, true).widgetHeadline, 'Focus · 8 min left', 'Focus is rendered only in the main card and widget');
equal(labels(split.primary, true), ['', '', '', '', '', '', '', ''], 'Focus leaves the badges clear');
equal(labels(stateAt(trip, -1), false), ['', '', '15:00', takeoffIcon,
    'Flight to Denver', '', 'departs 15:00', takeoffIcon], 'flight day lock line names the departure');
equal(labels(stateAt(trip, -1), true), ['', '', '', '', '', '', '', ''], 'private flight day leaves only weather');
equal(labels(stateAt(trip, 60), false), ['Denver', '', '· boards 14:10', takeoffIcon,
    'Flight to Denver', '', 'boards 14:10', takeoffIcon], 'known boarding replaces departure text at two hours');
equal(labels(stateAt(trip, 116), false), ['Gate B12', '', '· boards in 14 min', takeoffIcon,
    'Gate B12', '', '· boards in 14 min', takeoffIcon], 'boarding countdown starts with the gate');
const beforeBoarding = stateAt(trip, 116);
for (const [gate, seat, expected] of [['B12', '14C', 'Gate B12 · Seat 14C'], ['B12', '', 'Gate B12'],
    ['', '14C', 'Seat 14C'], ['', '', 'UA 1234']]) {
    const {calendarTitle, calendarStatus} = texts({...beforeBoarding, gate, seat});
    equal([calendarTitle, calendarStatus], ['Boards in 14 min', expected], 'calendar countdown shows known boarding details');
}
const {calendarFullTitle, calendarFullStatus} = texts(beforeBoarding);
equal([calendarFullTitle, calendarFullStatus], ['Gate B12 · boards in 14 min', 'Seat 14C · Departs 15:00'],
    'calendar countdown keeps the gate, seat and departure for accessibility');
equal(texts(stateAt(trip, 130)).widgetHeadline, 'Boarding · Gate B12', 'boarding begins at the documented time');
equal(texts(stateAt(trip, 130)).widgetDetail, 'UA 1234 · Seat 14C · Group 3', 'boarding details keep seat and group');
equal([texts(stateAt(trip, 130)).calendarTitle, texts(stateAt(trip, 130)).calendarStatus],
    ['Boarding · Gate B12', 'Seat 14C · Departs 15:00'], 'calendar boarding keeps the gate, seat and departure');
equal(texts(stateAt(connectEarly, 15)).widgetHeadline, 'Boarding · Denver', 'city replaces a missing gate');
equal(labels(stateAt(trip, 130), true), ['', '', 'at 15:00', calendarIcon, '', '', 'Event at 15:00', calendarIcon],
    'private boarding shows the departure time and calendar icons');
equal(texts(stateAt(trip, 181)).clockIcon, landIcon, 'landing uses the landing icon');
equal(texts(stateAt(trip, 181), true).clockStatus, 'until 16:00', 'private landing shows the end time');
equal(texts(earlyPick.primary).widgetHeadline, 'Breakfast tomorrow at 7:30', 'tomorrow headline');
equal(texts(earlyPick.primary).secondaryDetail, 'First of 2 events · done by 12:00', 'tomorrow multi-event detail');
const tomorrowTexts = texts(earlyPick.primary);
equal([tomorrowTexts.secondaryTitle, tomorrowTexts.secondaryFooterTitle, tomorrowTexts.secondaryFooterDetail],
    ['Breakfast tomorrow at 7:30', 'Breakfast', 'tomorrow at 7:30'], 'tomorrow keeps its calendar title and separates its footer time');
equal(texts(stateAt({events: [early]}, 360)).widgetDetail, '7:30 – 8:00', 'single event tomorrow detail');
equal(labels(earlyPick.primary, true), ['', '', 'at 7:30', calendarIcon, '', '', 'Event tomorrow at 7:30', calendarIcon],
    'tomorrow privacy leaves clock and lock times');
equal(labels(rain, true), ['Rain at 13:00', '', '', 'weather-showers-symbolic',
    'Rain at 13:00', '', '', 'weather-showers-symbolic'], 'weather stays visible with hide details on');
equal(texts(rain).widgetDetail, 'Until about 14:00', 'weather spell end text');
equal([texts(rain).secondaryFooterTitle, texts(rain).secondaryFooterDetail], ['Rain at 13:00', ''],
    'the weather footer shows the whole forecast title only');
const formatHour = date => date.getMinutes() ? '1:30 PM' : '1 PM';
const hourlyTexts = state => glanceStateTexts(state, {formatTime, formatHour});
equal(hourlyTexts({...rain, weather: {...rain.weather, until: at(90)}}).widgetDetail, 'Until about 1:30 PM',
    'the weather detail uses the hour formatter even off the hour');
equal(hourlyTexts(rain).clockTitle, 'Rain at 1 PM', 'the weather title uses the hour formatter');
equal(hourlyTexts(earlyPick.primary).clockStatus, '· 7:30', 'tomorrow keeps the ordinary time formatter');
const redacted = {events: [soon, morningFlight], now: noon};
equal(glancePick(redacted, {formatTime}).lockSecond.kind, 'flight-today', 'a flight can take the second lock slot');
equal(glancePick(redacted, {formatTime, hideDetails: true}).lockSecond, null, 'a hidden flight gives up the second lock slot');
equal(glancePick({events: [morningFlight], now: noon}, {formatTime, hideDetails: true}).clock, null,
    'a hidden flight gives up the clock slot');
for (const [wet, title] of [['snow', 'Snow at 13:00'], ['storm', 'Storm at 13:00'], ['', 'Dry by 13:00']])
    equal(texts({...rain, weather: {...rain.weather, wet}}).calendarTitle, title, 'weather title by precipitation type');
equal(labels(null, false), ['', '', '', '', '', '', '', ''], 'no candidate clears all badge labels');

const timerWidget = deadline => ({kind: 'clock-timer', config: {state: {deadline: +deadline}}});
const alarmWidget = {kind: 'clock-alarm', config: {alarm: {enabled: true, hour: 7, minute: 0, repeat: 'weekdays'}}};
const twoTimers = {events: [], clocks: [timerWidget(at(6)), timerWidget(at(5))]};
checkWindow(twoTimers, at(0), null, 'timer', 'timer starts precisely at five minutes');
checkWindow(twoTimers, at(6), 'timer', null, 'the last timer expires at its deadline');
const timer = glancePick({...twoTimers, now: noon}).primary;
const alarmOnly = {events: [], clocks: [alarmWidget]};
checkWindow(alarmOnly, at(360), null, 'alarm', 'alarm starts at 6 PM');
checkWindow(alarmOnly, at(720), 'alarm', 'alarm', 'midnight changes alarm detail');
checkWindow(alarmOnly, at(1140), 'alarm', null, 'ring ends the alarm window');
const alarm = glancePick({...alarmOnly, now: at(360)}).primary;
equal([texts(timer, true).clockStatus, texts(timer).calendarTitle, texts(timer).widgetDetail],
    ['· 5 min', 'Timer · 5 min left', 'Ends at 12:05'], 'the timer numbers are public');
equal([texts(alarm, true).calendarTitle, texts(alarm).calendarStatus, texts(alarm).clockStatus,
    texts(alarm).lockStatus, texts(glancePick({...alarmOnly, now: at(720)}).primary).calendarStatus],
['Alarm at 7:00', 'Tomorrow · Weekdays', '', '', 'Today'], 'alarm text and placement');
equal([glanceCanOpen(timer), glanceCanOpen(alarm), glanceEvent(timer), glanceEvent(alarm),
    glanceFooterEvent([room], {state: timer, secondary: alarm, now: noon}, noon, () => false)],
[false, false, undefined, undefined, room], 'eventless cards still get a footer');
equal([glanceDismissKey(timer), glanceDismissExpiry(timer), glanceDismissKey(alarm), glanceDismissExpiry(alarm)],
    [JSON.stringify(['timer', +at(5)]), +at(5) / 1000, JSON.stringify(['alarm', +at(1140)]), +at(1140) / 1000],
    'clock dismissals key and expire at their own deadlines');
equal(glancePick({...twoTimers, now: at(2), dismissed: new Set([glanceDismissKey(timer)])}).primary.deadline,
    +at(6), 'dismissed timer gives way to another timer');
equal(nextGlanceEdge({...twoTimers, now: at(2), dismissed: new Set([glanceDismissKey(timer)])}),
    at(5), 'a dismissed timer retains its deadline edge');

const phone = {id: 'phone', type: 'phone', paired: true, connected: true, battery: {level: 19}};
const table = event('table', 120, 180, {summary: 'Reservation at The Oak'});
const phoneInput = {events: [table], phones: [phone], details: new Map([[table.id, {address: true, place: '214 Oak St'}]])};
checkWindow(phoneInput, noon, null, 'phone-low', 'phone starts at the two-hour mark');
const phoneState = glancePick({...phoneInput, now: noon}).primary;
equal([texts(phoneState).clockStatus, texts(phoneState).calendarTitle, texts(phoneState).widgetDetail,
    texts(phoneState, true).calendarStatus, texts(phoneState).lockStatus, glanceCanOpen(phoneState)],
['at 19%', 'Phone at 19%', 'Table at The Oak in 120 min', 'Event in 120 min', '', false],
'phone preserves the percentage and hides the event title on request');
equal([glanceDismissKey(phoneState), glanceDismissExpiry(phoneState)],
    [JSON.stringify(['phone-low', phone.id, table.id, +table.date, +table.end]), +table.date / 1000],
    'phone dismissal follows the device and booking until it starts');
equal(glanceCandidates({...phoneInput, now: table.date}).map(state => state.kind), ['event-now'],
    'phone warning ends at the event start');
equal(glanceCandidates({...phoneInput, now: at(60), dismissed: new Set([glanceDismissKey({kind: 'event-ahead', event: table})])}),
    [], 'a dismissed restaurant stays hidden even as context for a phone warning');
const dinner = glancePick({...phoneInput, now: at(60)});
equal([dinner.primary.kind, dinner.secondary, texts(dinner.primary).calendarTitle,
    texts(dinner.primary).clockIcon, texts(dinner.primary, true).clockIcon, texts(dinner.primary, true).clockStatus],
['event-ahead', null, 'Table at The Oak', 'andromeda-restaurant-symbolic', calendarIcon, 'in 60 min'],
'restaurant is an ordinary address lead with a private title and icon, and cannot repeat in line two');

const stay = event('stay', 180, 1320, {summary: 'Stay at Oak Lodge'});
const stayInput = {events: [stay], details: new Map([[stay.id, {place: '214 Oak St', address: true}]])};
for (const [offset, before, after] of [[0, null, 'hotel-in'], [540, 'hotel-in', null],
    [1080, null, 'hotel-out'], [1440, 'hotel-out', null]])
    checkWindow(stayInput, at(offset), before, after, `hotel stage edge at ${offset}`);
const checkIn = glancePick({...stayInput, now: noon});
const checkOut = glancePick({...stayInput, now: at(1325)});
equal([checkIn.clock.kind, checkIn.lock.lock, texts(checkIn.primary).clockTitle, texts(checkIn.primary).calendarTitle,
    texts(checkIn.primary).calendarStatus, texts(checkIn.primary, true).lockStatus,
    texts(checkOut.primary).calendarTitle, texts(checkOut.primary).widgetStatus],
['hotel-in', 'beside', 'Check in · Oak Lodge', 'Check in at Oak Lodge', 'From 15:00 · 1 night · 214 Oak St',
    'Event at 15:00', 'Check out of Oak Lodge', 'By 10:00'], 'timed hotel surfaces and privacy');
const hotelTexts = state => {
    const {widgetTitle, widgetStatus, widgetAccessibleStatus, widgetHeadline, widgetDetail,
        calendarStatusLead, calendarPlace, calendarStatus} = texts(state);
    return [widgetTitle, widgetStatus, widgetAccessibleStatus, widgetHeadline, widgetDetail,
        calendarStatusLead, calendarPlace, calendarStatus];
};
equal(hotelTexts(checkIn.primary), ['Check in', 'From 15:00', 'From 15:00 · Oak Lodge',
    'Check in', 'From 15:00 · Oak Lodge', 'From 15:00 · 1 night', '214 Oak St', 'From 15:00 · 1 night · 214 Oak St'],
'timed check-in keeps the time ahead of the hotel or place');
equal(hotelTexts(checkOut.primary), ['Check out', 'By 10:00', 'By 10:00 · Oak Lodge',
    'Check out', 'By 10:00 · Oak Lodge', 'By 10:00', '214 Oak St', 'By 10:00 · 214 Oak St'],
'timed checkout keeps the time ahead of the hotel or place');
equal(hotelTexts({...checkOut.primary, place: ''}).slice(-3), ['By 10:00', '', 'By 10:00'],
    'timed checkout keeps a single status when no place is available');
equal([glanceDismissKey(checkIn.primary), glanceDismissExpiry(checkIn.primary), glanceDismissKey(checkOut.primary),
    glanceDismissExpiry(checkOut.primary)], [
    JSON.stringify(['hotel-in', stay.id, +stay.date, +stay.end]), +at(540) / 1000,
    JSON.stringify(['hotel-out', stay.id, +stay.date, +stay.end]), +at(1440) / 1000,
], 'hotel stages have independent keys and expire at their window ends');
const allDayStay = event('all-day', -2160, 720, {summary: stay.summary});
const allDayIn = glancePick({events: [allDayStay], now: at(-1440)}).primary;
const allDayOut = glancePick({events: [allDayStay], now: at(1080)}).primary;
equal(hotelTexts(allDayIn), ['Check in', 'Oak Lodge', 'Oak Lodge', 'Check in', 'Oak Lodge · 2 nights',
    '2 nights', '', '2 nights'], 'all-day check-in shows the hotel and length of stay');
equal(hotelTexts({...allDayIn, place: '214 Oak St'}).slice(-3), ['2 nights', '214 Oak St', '2 nights · 214 Oak St'],
    'all-day check-in shows the length of stay before the place');
equal(hotelTexts({...allDayOut, place: '214 Oak St'}), ['Check out', 'Oak Lodge', 'Oak Lodge', 'Check out', 'Oak Lodge',
    '', '214 Oak St', '214 Oak St'], 'all-day checkout shows only the hotel in widgets and the place on the card');
equal([texts(allDayOut).calendarStatus, texts(allDayOut, true).lockStatus], ['', 'Event today'],
    'all-day checkout without a place has no calendar status and keeps the private lock text');
equal(glanceCandidates({...stayInput, now: at(182)}).map(state => state.kind), ['hotel-in'],
    'a timed hotel never has an ordinary in-progress state');

const eveningCall = event('Online meeting', 480, 510);
const eveningDetails = new Map([[eveningCall.id, details.get(remote.id)]]);
const callAfterCheckIn = {events: [eveningCall, stay], details: eveningDetails};
checkWindow(callAfterCheckIn, at(470), 'hotel-in', 'event-soon',
    'a 3 PM check-in leaves the 8 PM online meeting with its 10-minute lead');
equal(stateAt(callAfterCheckIn, 470).overlap, false, 'the hotel stay does not overlap the meeting');
const lateCheckIn = event('Late check-in', 600, 2760, {summary: stay.summary});
const lateStayInput = {events: [early, lateCheckIn]};
equal(glanceCandidates({...lateStayInput, now: at(570)}), [], 'a 10 PM check-in still blocks tomorrow at 9:30 PM');
checkWindow(lateStayInput, at(600), null, 'tomorrow', 'the preview starts at check-in without waiting for checkout');
const allDayCheckIn = event('All-day check-in', -720, 2160, {summary: stay.summary});
checkWindow({events: [eveningCall, allDayCheckIn], details: eveningDetails}, at(420), 'hotel-in', 'event-ahead',
    'an all-day stay leaves the first timed meeting with its 60-minute lead');
equal(glanceCandidates({events: [early, allDayCheckIn], now: at(360)}).map(state => state.kind), ['hotel-in', 'tomorrow'],
    'an all-day stay leaves the 6 PM tomorrow preview available');

const atNoon = {now: noon, clocks: twoTimers.clocks, phones: [phone], details: phoneInput.details,
    events: [event('soon', 20, 45), departure, table, stay]};
equal(glanceCandidates(atNoon).map(state => state.kind),
    ['event-soon', 'timer', 'flight-departs', 'phone-low', 'hotel-in'], 'timer follows event-soon and precedes departure');
const forecast = {wetNow: false, hours: [
    {time: at(0), wet: ''}, {time: at(60), wet: 'rain'}, {time: at(120), wet: ''},
]};
equal(glanceCandidates({...atNoon, events: [event('ahead', 50, 90), table, stay, flight('later', 300, 390)],
    clocks: [], weather: forecast}).map(state => state.kind),
['event-ahead', 'phone-low', 'weather', 'hotel-in', 'flight-today'], 'phone and hotels rank between existing candidates');
equal(glanceCandidates({now: at(360), events: [event('early', 1140, 1200)], clocks: [alarmWidget]})
    .map(state => state.kind), ['tomorrow', 'alarm'], 'alarm follows tomorrow');

const dentist = event('Dentist', 180, 220);
const dentistDetails = {place: 'Oak Street Clinic', address: true, location: 'Oak Street Clinic, 214 Oak Street'};
const offered = {events: [dentist], details: new Map([[dentist.id, {...dentistDetails, offer: true}]])};
checkWindow(offered, at(0), null, 'travel-offer', 'offer opens three hours ahead');
checkWindow(offered, at(120), 'travel-offer', 'event-ahead', 'offer gives way at the ordinary lead time');
const offer = stateAt(offered, 0);
const offerText = texts(offer, true);
equal([offer.clock, offer.lock, offerText.clockTitle, offerText.lockTitle, offerText.calendarTitle, offerText.calendarStatus,
    offerText.widgetTitle, offerText.widgetStatus, offerText.widgetHeadline, offerText.widgetDetail, offerText.widgetIcon],
    [null, null, '', '', 'Dentist', '15:00 · Oak Street Clinic', 'Dentist', 'At 15:00 · Oak Street Clinic', 'Dentist',
        'At 15:00 · Oak Street Clinic', ''], 'offer keeps the calendar treatment and does not appear on the clock or lock screen');
equal(offerText.widgetStatusLead, 'At 15:00', 'the small widget can keep the offer time whole when the place is too wide');
const lateDentist = event('Late dentist', 500, 540);
for (const [offer, kinds] of [[true, ['travel-offer', 'alarm']], ['ask', ['alarm', 'travel-offer']]]) {
    equal(glanceCandidates({now: at(360), events: [lateDentist], clocks: [alarmWidget],
        details: new Map([[lateDentist.id, {...dentistDetails, offer}]])}).map(state => state.kind), kinds,
    'an unanswered question gives way to the next alarm');
}
const offerDismissed = {...offered, dismissed: new Set([glanceDismissKey(offer)])};
equal([glanceDismissExpiry(offer), stateAt(offerDismissed, 0), stateAt(offerDismissed, 130).kind],
    [+dentist.date / 1000, null, 'event-ahead'], 'offer dismissal lasts until the start and preserves the ordinary event');

const routed = {events: [dentist], details: new Map([[dentist.id, {...dentistDetails,
    travel: {leaveBy: at(145), minutes: 20, mode: 'car'}}]])};
for (const [offset, before, after] of [[85, null, 'leave-ahead'], [130, 'leave-ahead', 'leave'], [145, 'leave', 'leave'],
    [180, 'leave', 'event-now']])
    checkWindow(routed, at(offset), before, after, 'leave window edge at ' + offset);
for (const [offset, upper, lower, urgent] of [
    [85, 'Leave by 14:25', 'leave by 14:25', false],
    [130, 'Leave in 15 min', 'leave in 15 min', false],
    [145, 'Leave now', 'leave now', true],
]) {
    const state = stateAt(routed, offset);
    const full = texts(state);
    const hidden = texts(state, true);
    equal([state.clock, state.lock, full.clockTitle, full.clockPlace, full.clockStatus, full.lockTitle, full.lockPlace,
        full.lockStatus, full.calendarTitle, full.calendarStatus, full.calendarPlace, full.widgetTitle, full.widgetStatus,
        full.widgetHeadline, full.widgetDetail, full.urgent],
    ['replace', 'replace', 'Dentist', '', `· ${lower}`, 'Dentist', '', lower, upper, 'Dentist · about 20 min by car',
        '', 'Dentist', upper, upper, 'Dentist · about 20 min by car', urgent], 'leave text on each surface');
    equal([hidden.clockTitle, hidden.clockStatus, hidden.lockTitle, hidden.lockStatus, hidden.clockIcon, hidden.lockIcon,
        hidden.calendarStatus, hidden.widgetStatus, hidden.widgetDetail, hidden.urgent],
    ['', lower, '', upper, 'mark-location-symbolic', 'mark-location-symbolic', full.calendarStatus,
        upper, full.widgetDetail, urgent], 'hidden leave text keeps the location icon and status');
    equal(glanceDismissKey(state), glanceDismissKey({kind: 'event-soon', event: dentist}), 'leave shares the event dismissal');
    equal(glanceDismissExpiry(state), +dentist.end / 1000, 'leave dismissal lasts until the end');
}
for (const [mode, words] of [['transit', 'by transit'], ['walk', 'on foot']]) {
    const state = stateAt(routed, 145);
    equal(texts({...state, travel: {...state.travel, mode}}).calendarStatus, `Dentist · about 20 min ${words}`,
        'mode text always qualifies the duration');
}
const longTitle = 'Dentist appointment with a deliberately long title';
const longText = texts({...stateAt(routed, 85), event: {...dentist, summary: longTitle}});
equal([longText.calendarStatus, longText.calendarFullStatus, longText.widgetDetail, longText.widgetTitle],
    ['Dentist appointment wit… · about 20 min by car', `${longTitle} · about 20 min by car`,
        'Dentist appointment wit… · about 20 min by car', longTitle],
    'a long title is cut before the minutes, and stays whole for screen readers');
const spaced = glanceStateTexts(stateAt(routed, 85), {formatTime: () => '2:25 PM'});
equal([spaced.calendarTitle, spaced.widgetHeadline, spaced.widgetStatus],
    ['Leave by 2:25\u00a0PM', 'Leave by 2:25\u00a0PM', 'Leave by 2:25 PM'], 'a wrapping headline keeps the time on one line');
equal(glanceCandidates({...routed, now: at(145), events: [dentist, departure, event('Soon', 169, 180)],
    details: new Map([...routed.details, ...boardingDetails])}).map(state => state.kind),
['boarding', 'leave', 'event-soon'], 'leave follows boarding and outranks an event starting soon');
equal(glanceCandidates({...routed, now: at(85), events: [dentist, event('Ahead', 140, 150)],
    details: new Map([...routed.details, ['Ahead', {address: true}]])}).map(state => state.kind),
['leave-ahead', 'event-ahead'], 'leave-ahead outranks event-ahead');
const beforeDentist = event('Before dentist', 130, 175);
equal(glanceCandidates({...routed, now: at(170), events: [dentist, beforeDentist]}).map(
    state => [state.kind, state.next?.id ?? '']),
[['leave', ''], ['event-ending', dentist.id], ['event-ending', '']], 'a leave state does not erase an event handoff');

const stablePick = pick => JSON.stringify(pick, (key, value) =>
    key === 'minutes' || key === 'fraction' ? undefined : value);

// Arm one edge at a time. The minute tick may refresh counts, but it cannot explain a change
// of winner, placement, time, gate, handoff, or overlap. Include non-minute event starts.
function scanDay(start, end, seed) {
    const date = minutes => new Date(+start + minutes * minute);
    const events = Array.from({length: 12}, (_, index) => {
        const offset = 80 + ((seed * 23 + index * 143) % 1400);
        const begin = new Date(+date(offset) + (index % 3) * 13_000);
        return {id: `event ${index}`, date: begin, end: date(offset + 15 + (index * 17 % 121)),
            summary: index % 4 === 0 ? 'Flight to Denver (UA 1234)' : `Meeting ${index}`};
    });
    const dayDetails = new Map(events.map(({id, date: startTime}, i) => [id, i % 4 === 0 ?
        {boarding: {time: formatTime(new Date(+startTime - 40 * minute)), gate: `G${i}`}} :
        i % 3 === 0 ? {place: '214 Oak St', address: true, location: '214 Oak St, Springfield',
            ...(i % 2 ? {offer: true} : {travel: {leaveBy: new Date(+startTime - 32 * minute), minutes: 20, mode: 'car'}})} :
            {link: 'https://zoom.us/j/1', place: i % 3 === 1 ? '' : 'Room 4'}]));
    const hourly = Array.from({length: 12}, (_, index) => ({time: date(60 * (index + 1)),
        wet: index >= 2 && index < 5 ? 'rain' : ''}));
    const input = {events, details: dayDetails, weather: {wetNow: false, hours: hourly},
        focus: {phase: 'focus', duration: 25, endTime: (+date(360) + 1700) * 1000},
        dismissed: new Set()};
    const firstCandidate = glancePick({...input, now: start}).primary;
    if (seed % 2 && firstCandidate)
        input.dismissed.add(glanceDismissKey(firstCandidate));
    let previous = glancePick({...input, now: start});
    let edge = nextGlanceEdge({...input, now: start});
    for (let stamp = +start + minute; stamp <= end; stamp += minute) {
        const now = new Date(stamp);
        const next = glancePick({...input, now});
        const due = edge !== null && edge <= now;
        if (!due && stablePick(previous) !== stablePick(next))
            throw new Error(`Unscheduled pick change at ${now.toISOString()} on day ${seed}`);
        while (edge !== null && edge <= now) {
            const nextEdge = nextGlanceEdge({...input, now: edge});
            if (nextEdge !== null && nextEdge <= edge)
                throw new Error(`The edge did not advance at ${edge.toISOString()}`);
            edge = nextEdge;
        }
        previous = next;
    }
    checks++;
}

for (const [month, day, length] of [[2, 8, 23], [10, 1, 25], [11, 23, 24]]) {
    const start = new Date(2026, month, day);
    const end = new Date(2026, month, day + 1);
    equal((end - start) / (60 * minute), length, 'scan spans the actual local day length');
    for (let seed = 0; seed < 8; seed++)
        scanDay(start, end, seed);
}
print(`glance-candidates-test: ${checks} checks passed`);
