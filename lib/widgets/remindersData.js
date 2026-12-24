import GLib from 'gi://GLib';

import {escapeText, foldLine, utcStamp} from '../calendarWrite.js';

export const MAX_REMINDER_ROWS = 48;
// More than the tallest widget can show; the layout hides the ones that don't fit.
export const MAX_TODAY_ROWS = 16;
export const taskKey = (list, uid, rid = '') => JSON.stringify([list, uid, rid]);

const fields = time => [time.get_year(), time.get_month(), time.get_day(), time.get_hour(), time.get_minute(), time.get_second()];
const wallTime = (time, zone) => GLib.DateTime.new(zone, ...fields(time));
const asDay = time => time.format('%Y%m%d');
const usableTime = time => time && time.is_valid_time() && !time.is_null_time();

export function dateFromDay(day) {
    if (!/^\d{8}$/u.test(day))
        return null;
    const date = GLib.DateTime.new_utc(Number(day.slice(0, 4)), Number(day.slice(4, 6)), Number(day.slice(6)), 0, 0, 0);
    return date && asDay(date) === day ? date : null;
}

export function taskTime(component, kind, ICal, lookupZone = () => null) {
    const property = component.get_first_property(ICal.PropertyKind[`${kind}_PROPERTY`]);
    if (!property)
        return null;
    const time = property[`get_${kind.toLowerCase()}`]();
    if (!usableTime(time))
        return null;
    if (time.is_date())
        return {day: time.as_ical_string(), instant: null};
    const tzid = property.get_parameter_as_string('TZID');
    const zone = time.get_timezone() ||
        (tzid ? ICal.Timezone.get_builtin_timezone_from_tzid(tzid) || ICal.Timezone.get_builtin_timezone(tzid) || lookupZone(tzid) : null);
    if (zone)
        return {day: null, instant: time.as_timet_with_zone(zone)};
    // A DATE-TIME without TZID is floating. Interpret it in local wall time.
    return {day: null, instant: null, wall: fields(time)};
}

export function taskRecord(component, list, ICal, lookupZone) {
    const uid = component.get_uid();
    if (!uid || component.isa() !== ICal.ComponentKind.VTODO_COMPONENT)
        return null;
    const kinds = ICal.PropertyKind;
    const status = component.get_first_property(kinds.STATUS_PROPERTY)?.get_status();
    if (status === ICal.PropertyStatus.CANCELLED)
        return null;
    const rid = component.get_first_property(kinds.RECURRENCEID_PROPERTY)?.get_value_as_string() ?? '';
    const completed = taskTime(component, 'COMPLETED', ICal, lookupZone);
    const percent = component.get_first_property(kinds.PERCENTCOMPLETE_PROPERTY)?.get_percentcomplete();
    return {id: taskKey(list, uid, rid), uid, rid, list, title: component.get_summary() || 'Untitled reminder',
        due: taskTime(component, 'DUE', ICal, lookupZone), completed,
        done: status === ICal.PropertyStatus.COMPLETED || !!completed || percent === 100};
}

// Represent a series by its earliest occurrence without a detached component.
// EDS also sends detached occurrences, which may have moved or been completed.
export function nextOccurrence(component, ICal, detached) {
    const kinds = ICal.PropertyKind;
    const start = component.get_dtstart();
    if (!usableTime(start))
        return null;
    const eligible = time => usableTime(time) && !detached.has(time.as_ical_string()) &&
        !ICal.Property.recurrence_is_excluded(component, start, time);
    let first = eligible(start) ? start : null;
    const earlier = time => {
        if (eligible(time) && (!first || time.compare(first) < 0))
            first = time;
    };
    const properties = kind => {
        const result = [];
        for (let prop = component.get_first_property(kind); prop; prop = component.get_next_property(kind))
            result.push(prop);
        return result;
    };
    for (const prop of properties(kinds.RDATE_PROPERTY)) {
        const value = prop.get_rdate();
        const time = value.get_time();
        earlier(usableTime(time) ? time : value.get_period()?.get_start());
    }
    for (const prop of properties(kinds.RRULE_PROPERTY)) {
        const iter = ICal.RecurIterator.new(prop.get_rrule(), start);
        if (!iter)
            continue;
        const limit = detached.size + component.count_properties(kinds.EXDATE_PROPERTY) + 256;
        for (let i = 0; i < limit; i++) {
            const time = iter.next();
            if (!usableTime(time) || (first && time.compare(first) >= 0))
                break;
            if (eligible(time)) {
                first = time;
                break;
            }
        }
    }
    return first;
}

export function taskOccurrence(component, occurrence, ICal) {
    const instance = component.clone();
    const start = component.get_dtstart();
    const tzid = component.get_first_property(ICal.PropertyKind.DTSTART_PROPERTY)?.get_parameter_as_string('TZID');
    const rid = ICal.Property.new_recurrenceid(occurrence);
    if (tzid && !occurrence.is_date())
        rid.set_parameter_from_string('TZID', tzid);
    instance.add_property(rid);
    if (start.as_ical_string() !== occurrence.as_ical_string()) {
        const utc = GLib.TimeZone.new_utc();
        const shift = wallTime(occurrence, utc).to_unix() - wallTime(start, utc).to_unix();
        instance.get_first_property(ICal.PropertyKind.DTSTART_PROPERTY).set_dtstart(occurrence);
        const property = instance.get_first_property(ICal.PropertyKind.DUE_PROPERTY);
        const due = property?.get_due();
        if (usableTime(due)) {
            due.adjust(Math.trunc(shift / 86400), 0, 0, due.is_date() ? 0 : shift % 86400);
            property.set_due(due);
        }
    }
    return instance;
}

export function setTaskCompletion(component, done, now, ICal) {
    component.set_status(done ? ICal.PropertyStatus.COMPLETED : ICal.PropertyStatus.NEEDSACTION);
    const kinds = ICal.PropertyKind;
    const completed = component.get_first_property(kinds.COMPLETED_PROPERTY);
    if (done) {
        const stamp = ICal.Time.new_from_string(utcStamp(now));
        if (completed)
            completed.set_completed(stamp);
        else
            component.add_property(ICal.Property.new_completed(stamp));
    } else if (completed) {
        component.remove_property(completed);
    }
    const percent = component.get_first_property(kinds.PERCENTCOMPLETE_PROPERTY);
    if (percent)
        percent.set_percentcomplete(done ? 100 : 0);
    else
        component.add_property(ICal.Property.new_percentcomplete(done ? 100 : 0));
}

function localTime(value, zone) {
    if (!value || value.day)
        return null;
    return value.instant === null ? GLib.DateTime.new(zone, ...value.wall)
        : GLib.DateTime.new_from_unix_utc(value.instant).to_timezone(zone);
}

export function remindersModel(records, now) {
    const zone = now.get_timezone(), today = asDay(now), tomorrow = asDay(now.add_days(1));
    const rows = [];
    let doneCount = 0;
    for (const record of records) {
        const displayDone = record.pending ? record.wasDone : record.done;
        if (record.done) {
            const completedDay = record.completed?.day ?? localTime(record.completed, zone)?.format('%Y%m%d');
            if (completedDay !== today)
                continue;
            doneCount++;
        }
        const time = localTime(record.due, zone);
        const day = record.due?.day ?? (time ? asDay(time) : null);
        const overdue = day && (day < today || (!displayDone && time && time.compare(now) <= 0));
        const group = overdue ? 'Overdue' : day === today ? 'Today' : day === tomorrow ? 'Tomorrow'
            : day ? dateFromDay(day)?.format('%a, %b %e').replace(/ +/gu, ' ') || day : 'No date';
        // Completed items stay under their due day, including when finished early.
        const order = group === 'Overdue' ? '0' : group === 'Today' ? '1' : day ?? '99999999';
        rows.push({...record, displayDone, group, order, day, time: time?.format('%l:%M %p').trim() ?? '',
            moment: time?.to_unix() ?? -Infinity});
    }
    rows.sort((a, b) => a.order.localeCompare(b.order) || (a.day ?? '').localeCompare(b.day ?? '') ||
        a.moment - b.moment || Number(b.displayDone) - Number(a.displayDone) || a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
    const open = rows.filter(row => !row.done);
    const todayRows = rows.filter(row => row.order === '0' || row.order === '1');
    const dueCount = todayRows.filter(row => !row.done).length;
    const next = open.find(row => row.day && row.day > today);
    const nextLabel = next?.group === 'Tomorrow' ? 'Next one tomorrow' : next ? `Next one ${next.group}`
        : open.some(row => !row.day) ? 'Undated reminders' : 'No upcoming reminders';
    return {rows, open, todayRows, dueCount, doneCount, nextLabel};
}

export function reminderView({w, h}) {
    return w >= 3 && h >= 3 ? 'grouped' : w >= 4 ? 'wide' : 'today';
}

export function fittingReminderRows(heights, room, gap) {
    let count = 0;
    for (const height of heights) {
        if (height > room)
            break;
        room -= height + gap;
        count++;
    }
    return count;
}

export function taskIcal({title, date, time}, {uid, now}) {
    const lines = ['BEGIN:VTODO', `UID:${escapeText(uid)}`, `DTSTAMP:${utcStamp(now)}`,
        `SUMMARY:${escapeText(title)}`, 'STATUS:NEEDS-ACTION', 'PERCENT-COMPLETE:0'];
    if (time) {
        const due = GLib.DateTime.new(now.get_timezone(), date.get_year(), date.get_month(), date.get_day_of_month(),
            time.hour, time.minute, 0);
        if (!due || due.get_hour() !== time.hour || due.get_minute() !== time.minute)
            return null;
        lines.push(`DUE:${utcStamp(due)}`, 'BEGIN:VALARM', 'ACTION:DISPLAY',
            `TRIGGER;VALUE=DATE-TIME:${utcStamp(due)}`, `DESCRIPTION:${escapeText(title)}`, 'END:VALARM');
    } else {
        lines.push(`DUE;VALUE=DATE:${asDay(date)}`);
    }
    lines.push('END:VTODO', '');
    return lines.map(foldLine).join('\r\n');
}
