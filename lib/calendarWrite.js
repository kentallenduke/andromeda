import GLib from 'gi://GLib';

import {sourceRegistry} from './widgets/contactsData.js';

export class NoWritableCalendarError extends Error {}

export function escapeText(text) {
    return text.replace(/\\/g, '\\\\').replace(/\r\n|\r|\n/g, '\\n').replace(/[;,]/g, '\\$&');
}

export function foldLine(line) {
    let result = '';
    let length = 0;
    for (const char of line) {
        const point = char.codePointAt(0);
        const bytes = point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4;
        if (length + bytes > 75) {
            result += '\r\n ';
            length = 1;
        }
        result += char;
        length += bytes;
    }
    return result;
}

export function utcStamp(time) {
    return time.to_utc().format('%Y%m%dT%H%M%SZ');
}

export function eventIcal({title, date, start, end, notes}, {uid, now, timezone}) {
    const {year, month, day} = date;
    const lines = ['BEGIN:VEVENT', `UID:${escapeText(uid)}`, `DTSTAMP:${utcStamp(now)}`,
        `SUMMARY:${escapeText(title)}`];
    if (start) {
        const begin = GLib.DateTime.new(timezone, year, month, day, start.hour, start.minute, 0);
        const finish = end ? GLib.DateTime.new(timezone, year, month, day, end.hour, end.minute, 0) : null;
        lines.push(`DTSTART:${utcStamp(begin)}`,
            `DTEND:${utcStamp(finish && finish.compare(begin) > 0 ? finish : begin.add_hours(1))}`);
    } else {
        const begin = GLib.DateTime.new_utc(year, month, day, 0, 0, 0);
        lines.push(`DTSTART;VALUE=DATE:${begin.format('%Y%m%d')}`,
            `DTEND;VALUE=DATE:${begin.add_days(1).format('%Y%m%d')}`);
    }
    if (notes)
        lines.push(`DESCRIPTION:${escapeText(notes)}`);
    lines.push('END:VEVENT', '');
    return lines.map(foldLine).join('\r\n');
}

export function call(object, method, ...args) {
    return new Promise((resolve, reject) => {
        object[method](...args, (_source, result) => {
            try {
                resolve(object[`${method}_finish`](result));
            } catch (error) {
                reject(error);
            }
        });
    });
}

export async function addEvent(event, cancellable, {
    load = () => Promise.all([import('gi://EDataServer?version=1.2'), import('gi://ECal?version=2.0'),
        import('gi://ICalGLib?version=3.0')]),
    registry = sourceRegistry,
} = {}) {
    const [{default: EDataServer}, {default: ECal}, {default: ICal}] = await load();
    cancellable.set_error_if_cancelled();
    const sources = await registry(EDataServer);
    cancellable.set_error_if_cancelled();
    const preferred = sources.ref_default_calendar();
    const candidates = sources.list_enabled(EDataServer.SOURCE_EXTENSION_CALENDAR);
    const ordered = preferred ? [preferred, ...candidates.filter(source => source.uid !== preferred.uid)] : candidates;
    let connectionError;
    for (const source of ordered) {
        let client;
        try {
            client = await call(ECal.Client, 'connect', source, ECal.ClientSourceType.EVENTS, 5, cancellable);
        } catch (error) {
            cancellable.set_error_if_cancelled();
            connectionError ??= error;
            continue;
        }
        cancellable.set_error_if_cancelled();
        if (client.is_readonly())
            continue;

        const text = eventIcal(event, {uid: GLib.uuid_string_random(), now: GLib.DateTime.new_now_utc(),
            timezone: GLib.TimeZone.new_local()});
        const component = ICal.Component.new_from_string(text);
        if (!component)
            throw new Error('Could not create a calendar component');
        const [ok, uid] = await call(client, 'create_object', component, ECal.OperationFlags.NONE, cancellable);
        if (!ok || !uid)
            throw new Error('Calendar did not return an event ID');
        return {calendar: source.display_name, remove: async () => {
            const removed = await call(client, 'remove_object', uid, null, ECal.ObjModType.ALL, ECal.OperationFlags.NONE, null);
            if (!removed)
                throw new Error('Could not remove the calendar event');
        }};
    }
    throw connectionError ?? new NoWritableCalendarError();
}
