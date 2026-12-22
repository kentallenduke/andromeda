// Run without a display or session bus: gjs -m tools/drawer-time-test.js
import GLib from 'gi://GLib';
import {timeAnswer, timeQuestion} from '../lib/drawerTime.js';

let checks = 0;
function equal(actual, expected, label) {
    if (JSON.stringify(actual) !== JSON.stringify(expected))
        throw new Error(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    checks++;
}

// Fixed unix timestamps:
// 2026-12-21T15:56:00Z -> Monday Dec 21 10:56 AM in New York (-5), Tuesday Dec 22 00:56 AM in Tokyo (+9)
// 2026-12-22T03:56:00Z -> Monday Dec 21 10:56 PM in New York (-5), Tuesday Dec 22 12:56 PM in Tokyo (+9)
const DEC_22_TOKYO_NOON = Date.UTC(2026, 11, 22, 3, 56, 0) / 1000;
const DEC_21_UTC_NOON = Date.UTC(2026, 11, 21, 12, 0, 0) / 1000;
const MAR_15_UTC_NOON = Date.UTC(2026, 2, 15, 12, 0, 0) / 1000;
const MAR_08_DST_SPRING = Date.UTC(2026, 2, 8, 12, 0, 0) / 1000;

const nyOpts = {now: DEC_22_TOKYO_NOON, localZone: 'America/New_York', hour12: true, countryCode: 'US'};

// Now: spec example in Tokyo from New York (Tomorrow, 14 hours ahead).
equal(timeAnswer('time in tokyo', nyOpts), {
    kind: 'now',
    title: '12:56 PM',
    subtitle: 'Tokyo, Japan \u00b7 Tuesday, December 22',
    note: 'Tomorrow, 14 hours ahead of you',
    copy: '12:56 PM',
}, 'time in tokyo (12h)');

// 24-hour clock format.
equal(timeAnswer('time in tokyo', {...nyOpts, hour12: false}), {
    kind: 'now',
    title: '12:56',
    subtitle: 'Tokyo, Japan \u00b7 Tuesday, December 22',
    note: 'Tomorrow, 14 hours ahead of you',
    copy: '12:56',
}, 'time in tokyo (24h)');

// All "now" phrasings, case-insensitivity, trailing punctuation.
for (const query of [
    'time at tokyo',
    'current time in Tokyo.',
    'what time is it in tokyo?',
    "what's the time in tokyo!",
    'what is the time in TOKYO???',
    'tokyo time',
]) {
    const answer = timeAnswer(query, nyOpts);
    equal(answer?.kind, 'now', `${query} kind`);
    equal(answer?.title, '12:56 PM', `${query} title`);
    equal(answer?.copy, '12:56 PM', `${query} copy`);
}

// Empty region (zone abbreviation) drops region from subtitle.
equal(timeAnswer('time in utc', {now: DEC_21_UTC_NOON, localZone: 'America/New_York', hour12: true}), {
    kind: 'now',
    title: '12:00 PM',
    subtitle: 'UTC \u00b7 Monday, December 21',
    note: 'Today, 5 hours ahead of you',
    copy: '12:00 PM',
}, 'time in utc drops empty region');

// Same time as you.
equal(timeAnswer('time in new york', {now: DEC_21_UTC_NOON, localZone: 'America/New_York', hour12: true}), {
    kind: 'now',
    title: '7:00 AM',
    subtitle: 'New York, New York, United States \u00b7 Monday, December 21',
    note: 'Same time as you',
    copy: '7:00 AM',
}, 'same time as you');

// Yesterday, behind you (New York viewed from Tokyo at 03:56Z: NY is Dec 21 10:56 PM, Tokyo is Dec 22 12:56 PM).
equal(timeAnswer('time in new york', {now: DEC_22_TOKYO_NOON, localZone: 'Asia/Tokyo', hour12: true}), {
    kind: 'now',
    title: '10:56 PM',
    subtitle: 'New York, New York, United States \u00b7 Monday, December 21',
    note: 'Yesterday, 14 hours behind you',
    copy: '10:56 PM',
}, 'yesterday behind you');

// 1 hour singular gap (London vs Paris in winter: Paris is +1, London is 0).
equal(timeAnswer('time in paris', {now: DEC_21_UTC_NOON, localZone: 'Europe/London', hour12: true}), {
    kind: 'now',
    title: '1:00 PM',
    subtitle: 'Paris, France \u00b7 Monday, December 21',
    note: 'Today, 1 hour ahead of you',
    copy: '1:00 PM',
}, '1 hour singular gap');

// Asia/Kolkata: 5 hours 30 minutes ahead of UTC, and 30 minutes ahead of Asia/Karachi (UTC+5).
equal(timeAnswer('time in ist', {now: DEC_21_UTC_NOON, localZone: 'UTC', hour12: true}), {
    kind: 'now',
    title: '5:30 PM',
    subtitle: 'IST \u00b7 Monday, December 21',
    note: 'Today, 5 hours 30 minutes ahead of you',
    copy: '5:30 PM',
}, 'Asia/Kolkata vs UTC (5 hours 30 minutes)');

equal(timeAnswer('time in ist', {now: DEC_21_UTC_NOON, localZone: 'Asia/Karachi', hour12: true}), {
    kind: 'now',
    title: '5:30 PM',
    subtitle: 'IST \u00b7 Monday, December 21',
    note: 'Today, 30 minutes ahead of you',
    copy: '5:30 PM',
}, 'Asia/Kolkata vs Asia/Karachi (30 minutes)');

// Convert: spec example (London to New York on 2026-12-21, gap 5 hours).
const decOpts = {now: DEC_21_UTC_NOON, localZone: 'America/New_York', hour12: true};
equal(timeAnswer('3pm london to new york', decOpts), {
    kind: 'convert',
    title: '10:00 AM in New York',
    subtitle: '3:00 PM in London =',
    note: 'Same day, London is 5 hours ahead',
    copy: '10:00 AM',
}, '3pm london to new york (winter 5h)');

// Convert to local time forms: <clock> <place>, <clock> in <place>, <clock> to <place>.
for (const query of [
    '3pm london',
    '3 pm in london',
    '3 p.m. to london',
    '15:00 london',
    'what time is 3pm in london?',
    'what is 3pm london',
    "what's 3pm london to here?",
    '3pm london in my time',
    '3pm london to local time',
]) {
    equal(timeAnswer(query, decOpts), {
        kind: 'convert',
        title: '10:00 AM your time',
        subtitle: '3:00 PM in London =',
        note: 'Same day, London is 5 hours ahead',
        copy: '10:00 AM',
    }, `convert to local: ${query}`);
}

// Convert FROM local time (here, my time, local time).
for (const query of ['10am here to london', '10:00 am my time in london', '10am local time to london']) {
    equal(timeAnswer(query, decOpts), {
        kind: 'convert',
        title: '3:00 PM in London',
        subtitle: '10:00 AM your time =',
        note: 'Same day, your time is 5 hours behind',
        copy: '3:00 PM',
    }, `convert from local: ${query}`);
}

// Daylight saving: London to New York on 2026-03-15 (US on EDT -4, UK still GMT 0 -> gap 4 hours).
equal(timeAnswer('3pm london to new york', {now: MAR_15_UTC_NOON, localZone: 'UTC', hour12: true}), {
    kind: 'convert',
    title: '11:00 AM in New York',
    subtitle: '3:00 PM in London =',
    note: 'Same day, London is 4 hours ahead',
    copy: '11:00 AM',
}, '3pm london to new york (2026-03-15 DST gap 4h)');

// Daylight saving: London to New York on 2026-12-21 (gap 5 hours).
equal(timeAnswer('3pm london to new york', {now: DEC_21_UTC_NOON, localZone: 'UTC', hour12: true}), {
    kind: 'convert',
    title: '10:00 AM in New York',
    subtitle: '3:00 PM in London =',
    note: 'Same day, London is 5 hours ahead',
    copy: '10:00 AM',
}, '3pm london to new york (2026-12-21 winter gap 5h)');

// Asia/Kolkata conversion with 30-minute gap.
equal(timeAnswer('3:30 pm ist to london', {now: DEC_21_UTC_NOON, localZone: 'UTC', hour12: true}), {
    kind: 'convert',
    title: '10:00 AM in London',
    subtitle: '3:30 PM in IST =',
    note: 'Same day, IST is 5 hours 30 minutes ahead',
    copy: '10:00 AM',
}, '3:30 pm ist to london');

// Convert: Next day, Previous day, Same time in both places, noon, midnight, 24h.
equal(timeAnswer('10pm london to tokyo', {now: DEC_21_UTC_NOON, localZone: 'UTC', hour12: true}), {
    kind: 'convert',
    title: '7:00 AM in Tokyo',
    subtitle: '10:00 PM in London =',
    note: 'Next day, London is 9 hours behind',
    copy: '7:00 AM',
}, 'convert next day');

equal(timeAnswer('1am london to new york', {now: DEC_21_UTC_NOON, localZone: 'UTC', hour12: true}), {
    kind: 'convert',
    title: '8:00 PM in New York',
    subtitle: '1:00 AM in London =',
    note: 'Previous day, London is 5 hours ahead',
    copy: '8:00 PM',
}, 'convert previous day');

equal(timeAnswer('noon utc to london', {now: DEC_21_UTC_NOON, localZone: 'UTC', hour12: true}), {
    kind: 'convert',
    title: '12:00 PM in London',
    subtitle: '12:00 PM in UTC =',
    note: 'Same time in both places',
    copy: '12:00 PM',
}, 'noon + same time in both places');

equal(timeAnswer('midnight london to new york', {now: DEC_21_UTC_NOON, localZone: 'UTC', hour12: false}), {
    kind: 'convert',
    title: '19:00 in New York',
    subtitle: '00:00 in London =',
    note: 'Previous day, London is 5 hours ahead',
    copy: '19:00',
}, 'midnight + 24h');

// Skipped DST hour gives what GLib gives.
const nyTz = GLib.TimeZone.new_identifier('America/New_York');
const glibSkipped = GLib.DateTime.new(nyTz, 2026, 3, 8, 2, 30, 0);
const glibSkippedUtc = glibSkipped.to_timezone(GLib.TimeZone.new_identifier('UTC'));
const skippedAnswer = timeAnswer('2:30 am new york to utc', {now: MAR_08_DST_SPRING, localZone: 'UTC', hour12: false});
equal(skippedAnswer?.kind, 'convert', 'skipped DST hour resolves');
equal(skippedAnswer?.copy, `${String(glibSkippedUtc.get_hour()).padStart(2, '0')}:${String(glibSkippedUtc.get_minute()).padStart(2, '0')}`,
    'skipped DST hour matches GLib');

// Custom find injection works.
const fakeFind = name => name.toLowerCase() === 'mars'
    ? {name: 'Mars Base', region: '', zone: 'UTC', location: null, sure: true} : null;
equal(timeAnswer('mars time', {now: DEC_21_UTC_NOON, localZone: 'UTC', hour12: false, find: fakeFind}), {
    kind: 'now',
    title: '12:00',
    subtitle: 'Mars Base \u00b7 Monday, December 21',
    note: 'Same time as you',
    copy: '12:00',
}, 'injected find function');

// Non-sure city works with "time in <place>" and qualified "<place> time", but not bare "<place> time".
equal(timeAnswer('time in portland', decOpts)?.kind, 'now', 'time in portland works');
equal(timeAnswer('reading time', decOpts), null, 'bare reading time is null');
equal(timeAnswer('portland maine time', decOpts)?.kind, 'now', 'qualified portland maine time works');

// Required nulls (including non-sure "<place> time").
for (const query of [
    'time', 'time in', 'lunch time', 'time machine',
    '3 london', '25:00 london', '24:00 london', '0pm london', '13pm london',
    '15:30 pm london', '3:60 pm london', 'time in xyzzy', '3pm',
    'reading time', 'nice time', 'bath time',
    '', '   ', null, undefined,
])
    equal(timeAnswer(query, decOpts), null, `null for ${JSON.stringify(query)}`);

// 12:30 AM Tuesday, December 22 in Kiritimati is 11:30 PM Sunday, December 20 in Pago Pago.
const dateLine = {now: Date.UTC(2026, 11, 21, 10, 30) / 1000, localZone: 'Pacific/Kiritimati', hour12: true};
equal(timeAnswer('time in pago pago', dateLine).note, '2 days ago, 25 hours behind you', 'two calendar days back');

for (const query of ['15:00 UTC in To', '3pm london to', 'What is 3 p.m. london in new y', 'noon in par', 'time in xyzzy', 'whats the time in xyzzy'])
    equal(timeQuestion(query), true, `time question: ${query}`);
for (const query of ['time', 'time machine', '3pm meeting', 'midnight in', 'what is noon', '15 to 20', 'who is ada lovelace'])
    equal(timeQuestion(query), query === 'midnight in', `time question shape: ${query}`);

print(`Drawer time: ${checks} checks passed`);
