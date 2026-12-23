import GLib from 'gi://GLib';
import {glanceAlarms, glanceTimers} from '../lib/clockGlance.js';

GLib.setenv('TZ', 'America/New_York', true);

let checks = 0;
function equal(actual, expected, message) {
    if (JSON.stringify(actual) !== JSON.stringify(expected))
        throw new Error(`${message}: ${JSON.stringify(actual)}`);
    checks++;
}

const minute = 60_000;
const start = +new Date(2026, 11, 23, 12);
const timer = (deadline, extra = {}) => ({kind: 'clock-timer', config: {state: {deadline, ...extra}}});
const timers = [timer(start + 6 * minute), timer(start + 5 * minute),
    timer(start + minute, {paused: true}), timer(start + minute, {finished: true}), timer(null)];
const at = (fn, clocks, now, edges = []) =>
    fn(clocks, new Date(now), (begin, end) => begin <= now && now < end, edge => edges.push(edge));

equal(at(glanceTimers, timers, start - 1), [], 'outside the last five minutes');
equal(at(glanceTimers, timers, start).map(timer => timer.minutes), [5], 'five-minute edge is inclusive');
equal(at(glanceTimers, timers, start + minute).map(timer => timer.minutes), [4, 5], 'running timers sort by deadline');
equal(at(glanceTimers, timers, start + 4 * minute + 30_000).map(timer => timer.minutes), [1, 2], 'round up');
equal(at(glanceTimers, timers, start + 5 * minute).map(timer => timer.minutes), [1], 'finished timer gives way');
equal(at(glanceTimers, timers, start + 6 * minute), [], 'deadlines are exclusive');

const alarm = (hour, repeat, extra = {}) => ({kind: 'clock-alarm', config: {alarm: {
    hour, minute: 0, repeat, enabled: true, ...extra,
}}});
const date = (day, hour, minutes = 0) => +new Date(2026, 11, day, hour, minutes);
const weekday = alarm(7, 'weekdays');
equal(at(glanceAlarms, [weekday], date(25, 18)), [], 'Friday evening has no Saturday weekday ring');
equal(at(glanceAlarms, [weekday], date(27, 18) - 1), [], 'no alarm just before 6 PM');
equal(at(glanceAlarms, [weekday], date(27, 18)),
    [{kind: 'alarm', ring: date(28, 7), today: false, repeat: 'Weekdays'}], 'Sunday evening shows the Monday ring');
const edges = [];
equal(at(glanceAlarms, [weekday], date(28, 0) - 1, edges)[0].today, false, 'before midnight');
equal(edges, [date(28, 0)], 'midnight changes the detail');
equal(at(glanceAlarms, [weekday], date(28, 0))[0].today, true, 'after midnight');
equal(at(glanceAlarms, [weekday], date(28, 7)), [], 'the ring ends the window');
equal(at(glanceAlarms, [alarm(12, 'daily')], date(27, 18)), [], 'noon is excluded');
equal(at(glanceAlarms, [alarm(7, 'once', {enabled: false})], date(27, 18)), [], 'disabled alarm');
const snoozed = alarm(7, 'once', {snoozeUntil: date(28, 7, 10)});
equal(at(glanceAlarms, [snoozed, alarm(9, 'daily')], date(28, 7, 1)).map(alarm => alarm.ring),
    [date(28, 7, 10), date(28, 9)], 'snooze supplies the next ring and alarms sort by time');
equal(at(glanceAlarms, [snoozed], date(28, 7, 10)), [], 'stale snooze is ignored');
const spring = alarm(2, 'daily', {minute: 30});
equal(at(glanceAlarms, [spring], +new Date(2026, 2, 7, 18))[0].ring,
    +new Date(2026, 2, 8, 3), 'spring-forward alarm uses the next valid local time');
print(`clock-glance-test: ${checks} checks passed`);
