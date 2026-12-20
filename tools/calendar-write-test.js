// Run with gjs -m tools/calendar-write-test.js. The calendar backend is a fixture.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {addEvent, eventIcal, NoWritableCalendarError} from '../lib/calendarWrite.js';

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

const event = {title: 'Planning, notes; path \\new\nATTENDEE:fake', date: {year: 2026, month: 12, day: 31},
    start: {hour: 21, minute: 40}, end: {hour: 22, minute: 30}, notes: 'First\r\nSecond'};
const icalOptions = {uid: 'fixture', now: GLib.DateTime.new_utc(2026, 12, 16, 12, 0, 0),
    timezone: GLib.TimeZone.new_identifier('America/New_York')};
const ical = eventIcal(event, icalOptions);
assert(ical.includes('SUMMARY:Planning\\, notes\\; path \\\\new\\nATTENDEE:fake\r\n') &&
    ical.includes('DESCRIPTION:First\\nSecond\r\n') && !ical.includes('\r\nATTENDEE'), 'Escape iCalendar text');
assert(ical.includes('DTSTART:20270101T024000Z\r\nDTEND:20270101T033000Z\r\n') &&
    ical.includes('DTSTAMP:20261216T120000Z'), 'Use UTC for a timed event');
assert(eventIcal({...event, end: null}, icalOptions).includes('DTEND:20270101T034000Z'), 'Default to one hour');
assert(eventIcal({...event, start: null}, icalOptions)
    .includes('DTSTART;VALUE=DATE:20261231\r\nDTEND;VALUE=DATE:20270101'), 'All-day end is the next date');
const longNotes = 'é📅'.repeat(70);
const folded = eventIcal({...event, notes: longNotes}, icalOptions);
assert(folded.split('\r\n').every(line => new TextEncoder().encode(line).length <= 75) &&
    folded.replaceAll('\r\n ', '').includes(`DESCRIPTION:${longNotes}\r\n`), 'Fold without splitting UTF-8 characters');

const source = (uid, readonly = false) => ({uid, readonly, display_name: uid});
const personal = source('Personal');
const shared = source('Shared', true);
const work = source('Work');

function fixture(preferred, enabled, {connectError, createError, removeError} = {}) {
    const calls = [];
    const complete = (callback, value, error) => callback(null, {value, error});
    const finish = result => {
        if (result.error)
            throw result.error;
        return result.value;
    };
    const Client = {
        connect(item, type, _wait, _cancellable, callback) {
            calls.push(['connect', item.uid, type]);
            const client = {
                is_readonly: () => item.readonly,
                create_object(component, flags, _operation, done) {
                    calls.push(['create', item.uid, component, flags]);
                    complete(done, [true, 'server-uid'], createError);
                },
                create_object_finish: finish,
                remove_object(uid, rid, mode, flags, _operation, done) {
                    calls.push(['remove', item.uid, uid, rid, mode, flags]);
                    complete(done, true, removeError);
                },
                remove_object_finish: finish,
            };
            complete(callback, client, item === preferred ? connectError : null);
        },
        connect_finish: finish,
    };
    const ECal = {Client, ClientSourceType: {EVENTS: 1}, ObjModType: {ALL: 7}, OperationFlags: {NONE: 0}};
    const ICal = {Component: {new_from_string: text => text}};
    const registry = {ref_default_calendar: () => preferred, list_enabled: () => enabled};
    return {calls, dependencies: {
        load: async () => [{default: {}}, {default: ECal}, {default: ICal}],
        registry: async () => registry,
    }};
}

async function rejects(callback, check, message) {
    try {
        await callback();
    } catch (error) {
        assert(check(error), message);
        return;
    }
    throw new Error(`Expected an error: ${message}`);
}

const write = (dependencies, cancellable = new Gio.Cancellable()) => addEvent(event, cancellable, dependencies);
const defaults = fixture(work, [shared, personal, work]);
const created = await write(defaults.dependencies);
assert(created.calendar === 'Work' && defaults.calls.length === 2, 'Prefer the writable default over registry order');
assert(defaults.calls[1][2].startsWith('BEGIN:VEVENT\r\n'), 'Write the generated event component');
await created.remove();
assert(JSON.stringify(defaults.calls.at(-1)) === JSON.stringify(['remove', 'Work', 'server-uid', null, 7, 0]),
    'Undo removes the server-assigned UID from the same calendar');

const fallback = fixture(shared, [personal, shared, work]);
assert((await write(fallback.dependencies)).calendar === 'Personal' &&
    fallback.calls.map(call => call[1]).join() === 'Shared,Personal,Personal', 'Use the first enabled writable fallback');
const offline = fixture(work, [personal], {connectError: new Error('Offline')});
assert((await write(offline.dependencies)).calendar === 'Personal', 'Try a fallback if the default cannot be opened');
const readonly = fixture(shared, [shared]);
await rejects(() => write(readonly.dependencies), error => error instanceof NoWritableCalendarError, 'Report no writable calendar');
const failed = new Error('Write failed');
const broken = fixture(work, [work, personal], {createError: failed});
await rejects(() => write(broken.dependencies), error => error === failed, 'Propagate write errors');
assert(broken.calls.length === 2, 'Do not create a second event in another calendar after a write error');

const removeError = new Error('Remove failed');
const undo = await write(fixture(work, [work], {removeError}).dependencies);
await rejects(undo.remove, error => error === removeError, 'Propagate undo errors');
const stopped = new Gio.Cancellable();
stopped.cancel();
const cancelled = fixture(work, [work]);
await rejects(() => write(cancelled.dependencies, stopped), error => stopped.is_cancelled() && !!error, 'Respect cancellation');
assert(!cancelled.calls.length, 'Cancellation prevents calendar access');
print('PASS: iCalendar formatting, calendar selection, undo, errors and cancellation');
