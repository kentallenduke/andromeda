// No display, Shell or session bus: gjs -m tools/glance-test.js
import {glancePick, glanceStateTexts, nextGlanceEdge} from '../lib/glance.js';
import {glanceRowLayout} from '../lib/widgets/resizeLayout.js';

const minute = 60_000;
const start = +new Date(2026, 11, 9, 12, 30);
const date = minutes => new Date(start + minutes * minute);
const event = (summary, begin, end) => ({id: summary, date: date(begin), end: date(end), summary});
const meeting = event('Design review', 0, 60);
const denver = event('Flight to Denver (UA 1234)', 0, 130);
const formatTime = value => `${value.getHours()}:${String(value.getMinutes()).padStart(2, '0')}`;
const texts = (state, hideDetails = false, hideLockDetails = hideDetails) =>
    glanceStateTexts(state, {hideDetails, hideLockDetails, formatTime});
const pick = (offset, events, focus) => glancePick({now: date(offset), events, focus}).primary;
let checks = 0;

function equal(actual, expected, description) {
    if (JSON.stringify(actual) !== JSON.stringify(expected))
        throw new Error(`${description}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    checks++;
}

equal(pick(0, [event('Timed exactly 24 hours', 0, 1440)]).kind, 'event-now', 'a timed 24-hour event qualifies');
equal(pick(-2, [event('Flight to Denver', 0, 80)]).kind, 'event-soon',
    'a malformed flight title stays an ordinary event');

for (const phase of ['focus', 'short', 'long']) {
    const focus = {phase, duration: 20, endTime: +date(6) * 1000};
    equal(pick(-1, [meeting], focus).kind, 'event-soon', 'soon beats Focus');
    equal(pick(-100, [], focus).fraction, 1, 'Focus fraction caps at one');
    const state = pick(0, [meeting], focus);
    equal([state.kind, state.fraction, state.minutes], ['focus', 0.3, 6], 'Focus wins over a current event');
    const {calendarTitle, calendarStatus, widgetHeadline, clockTitle, lockTitle} = texts(state);
    equal([calendarTitle, calendarStatus, widgetHeadline, clockTitle, lockTitle],
        [`${phase === 'focus' ? 'Focus' : 'Break'} · 6 min left`, 'Ends at 12:36', 'Focus · 6 min left', '', ''],
        `visible Focus labels for the ${phase} phase`);
    equal(pick(6, [meeting], focus).kind, 'event-now', 'an elapsed Focus phase yields its slot');
}

for (const hidden of [false, true]) {
    const state = pick(-1, [{...meeting, summary: ''}]);
    const {clockTitle, clockStatus, lockTitle, lockStatus, calendarTitle, calendarStatus, widgetDetail} = texts(state, hidden);
    equal([clockTitle, clockStatus, lockTitle, lockStatus, calendarTitle, calendarStatus, widgetDetail],
        [hidden ? '' : 'Event', hidden ? 'in 1 min' : '· in 1 min', hidden ? '' : 'Event',
            hidden ? 'Event in 1 min' : 'in 1 min', 'Event', 'In 1 min · 12:30', '12:30 – 13:30'],
        'an untitled event uses Event and keeps the time with details hidden');
}

const departing = pick(-1, [denver]);
const {calendarStatus, widgetHeadline, widgetDetail} = texts(departing);
equal([calendarStatus, widgetHeadline, widgetDetail],
    ['UA 1234 · Departs 12:30', 'Flight to Denver at 12:30', 'UA 1234 · Boards about 11:50'],
    'the estimate is only in the large widget detail');
const {clockStatus, clockIcon, lockStatus, lockIcon} = texts(departing, false, true);
equal([clockStatus, clockIcon, lockStatus, lockIcon],
    ['· departs 12:30', 'andromeda-flight-takeoff-symbolic', 'Event at 12:30', 'x-office-calendar-symbolic'],
    'lock redaction leaves the ordinary clock untouched');

for (const [minutes, status, left] of [
    [45, '45 min left', '45 min'], [60, '1h left', '1 hr'], [61, '1h 1m left', '1 hr 1 min'],
    [120, '2h left', '2 hr'], [130, '2h 10m left', '2 hr 10 min'],
]) {
    const state = pick(130 - minutes, [denver]);
    const {widgetStatus, widgetAccessibleStatus, calendarStatus, lockStatus, clockIcon} = texts(state);
    equal([widgetStatus, widgetAccessibleStatus, calendarStatus, lockStatus, clockIcon],
        [status, `Lands in ${left}`, `UA 1234 · Lands in ${left}`, `lands in ${left}`, 'andromeda-flight-land-symbolic'],
        `landing duration of ${minutes} minutes on all surfaces`);
}

const connection = event('Flight to Seattle (AS 124)', 150, 280);
const soon = event('Near landing', 135, 180);
equal(pick(129, [denver, connection, soon]).event, soon, 'event soon wins during landing');
equal(nextGlanceEdge({now: date(129), events: [denver, connection, soon]}), date(130),
    'landing wakes the source behind the meeting');
equal(pick(130, [denver, connection]).event, connection, 'the connection wins when the first flight lands');
equal(pick(16, [denver, event('Flight to Seattle (AS 124)', 15, 150)]).event, denver,
    'the earliest flight wins with overlapping flights');

const row = {width: 344, gap: 8, fullDate: 114, shortDate: 57, weatherNeed: 78,
    eventNeed: 145, eventMin: 90, wholeWeather: true};
const standard = glanceRowLayout(row);
equal([standard.short, standard.weather >= row.weatherNeed, standard.event >= row.eventNeed],
    [true, true, true], 'shorten the date to keep the whole temperature and time');
for (const need of [210, 255]) {
    const fit = glanceRowLayout({...row, eventNeed: need});
    equal([fit.weather, fit.event >= need, fit.date + fit.gap + fit.event],
        [0, true, row.width], 'give the full width of the weather and its gap to the event when needed');
}
const narrow = glanceRowLayout({...row, width: 125});
equal([narrow.date, narrow.weather, narrow.event], [0, 0, 125],
    'give an exceptionally narrow row to the status');

print(`glance-test: ${checks} checks passed`);
