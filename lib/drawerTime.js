import GLib from 'gi://GLib';
import {findPlace} from './drawerPlaces.js';

const DAYS = ['', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const MONTHS = ['', 'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'];

const NOW_PATTERNS = [
    /^time\s+(?:in|at)\s+(.+)$/i,
    /^current\s+time\s+(?:in|at)\s+(.+)$/i,
    /^what\s+time\s+is\s+it\s+(?:in|at)\s+(.+)$/i,
    /^(?:what['’]s|whats|what\s+is)\s+the\s+time\s+(?:in|at)\s+(.+)$/i,
];
const BARE_TIME_RE = /^(.+?)\s+time$/i;
const CONVERT_CUE_RE = /^(?:what\s+time\s+is|what\s+is|what['’]s|whats)\s+/i;
const MERIDIEM_START_RE = /^(?:a\.m\.|p\.m\.|am|pm)(?:\s|$)/i;
const LOCAL_NAMES = new Set(['here', 'my time', 'local time']);

function resolveTimeZone(zone) {
    if (typeof zone === 'string')
        return GLib.TimeZone.new_identifier(zone);
    return zone || GLib.TimeZone.new_local();
}

function formatClock(dt, hour12) {
    const hour = dt.get_hour();
    const minute = String(dt.get_minute()).padStart(2, '0');
    if (!hour12)
        return `${String(hour).padStart(2, '0')}:${minute}`;
    const meridiem = hour >= 12 ? 'PM' : 'AM';
    return `${hour % 12 || 12}:${minute} ${meridiem}`;
}

function formatDate(dt) {
    return `${DAYS[dt.get_day_of_week()]}, ${MONTHS[dt.get_month()]} ${dt.get_day_of_month()}`;
}

function calendarDayDelta(a, b) {
    const dayA = Date.UTC(a.get_year(), a.get_month() - 1, a.get_day_of_month());
    const dayB = Date.UTC(b.get_year(), b.get_month() - 1, b.get_day_of_month());
    return Math.round((dayA - dayB) / 86_400_000);
}

function formatGap(absMinutes) {
    const hours = Math.floor(absMinutes / 60);
    const minutes = absMinutes % 60;
    const parts = [];
    if (hours)
        parts.push(hours === 1 ? '1 hour' : `${hours} hours`);
    if (minutes)
        parts.push(minutes === 1 ? '1 minute' : `${minutes} minutes`);
    return parts.join(' ');
}

function parseLeadingClock(text) {
    let match = /^(noon|midnight)\s+(.+)$/i.exec(text);
    if (match)
        return {hour: match[1].toLowerCase() === 'noon' ? 12 : 0, minute: 0, rest: match[2].trim()};

    match = /^(\d{1,2})(?::(\d{2}))?\s*(a\.m\.|p\.m\.|am|pm)\s+(.+)$/i.exec(text);
    if (match) {
        const rawHour = Number(match[1]);
        const minute = match[2] ? Number(match[2]) : 0;
        if (rawHour < 1 || rawHour > 12 || minute > 59)
            return null;
        const isPm = match[3].toLowerCase().startsWith('p');
        const hour = isPm ? (rawHour === 12 ? 12 : rawHour + 12) : (rawHour === 12 ? 0 : rawHour);
        return {hour, minute, rest: match[4].trim()};
    }

    match = /^(\d{1,2}):(\d{2})\s+(.+)$/i.exec(text);
    if (match) {
        const rest = match[3].trim();
        if (MERIDIEM_START_RE.test(rest))
            return null;
        const hour = Number(match[1]);
        const minute = Number(match[2]);
        if (hour > 23 || minute > 59)
            return null;
        return {hour, minute, rest};
    }

    return null;
}

function resolveEndpoint(raw, localTz, countryCode, find) {
    const cleaned = raw.trim();
    if (!cleaned)
        return null;
    if (LOCAL_NAMES.has(cleaned.toLowerCase()))
        return {local: true, name: 'your time', tz: localTz};
    const place = find(cleaned, countryCode);
    if (!place)
        return null;
    const tz = GLib.TimeZone.new_identifier(place.zone);
    if (!tz)
        return null;
    return {local: false, name: place.name, tz};
}

function buildNowAnswer(place, now, localTz, hour12) {
    const targetTz = GLib.TimeZone.new_identifier(place.zone);
    if (!targetTz)
        return null;
    const utc = GLib.DateTime.new_from_unix_utc(now);
    const targetDt = utc.to_timezone(targetTz);
    const localDt = utc.to_timezone(localTz);

    const clock = formatClock(targetDt, hour12);
    const placeLabel = place.region ? `${place.name}, ${place.region}` : place.name;
    const subtitle = `${placeLabel} \u00b7 ${formatDate(targetDt)}`;

    const diffMin = Math.round((targetDt.get_utc_offset() - localDt.get_utc_offset()) / 60_000_000);
    let note;
    if (diffMin === 0) {
        note = 'Same time as you';
    } else {
        const delta = calendarDayDelta(targetDt, localDt);
        const day = {'-2': '2 days ago', '-1': 'Yesterday', '0': 'Today', '1': 'Tomorrow', '2': 'In 2 days'}[delta];
        const direction = diffMin > 0 ? 'ahead of you' : 'behind you';
        note = `${day}, ${formatGap(Math.abs(diffMin))} ${direction}`;
    }

    return {kind: 'now', title: clock, subtitle, note, copy: clock};
}

function tryNow(cleaned, now, localTz, hour12, countryCode, find) {
    for (const pattern of NOW_PATTERNS) {
        const match = pattern.exec(cleaned);
        if (!match)
            continue;
        const place = find(match[1], countryCode);
        return place ? buildNowAnswer(place, now, localTz, hour12) : null;
    }

    const bare = BARE_TIME_RE.exec(cleaned);
    if (bare) {
        const place = find(bare[1], countryCode);
        if (place && place.sure)
            return buildNowAnswer(place, now, localTz, hour12);
    }
    return null;
}

function tryConvert(cleaned, now, localTz, hour12, countryCode, find) {
    const stripped = cleaned.replace(CONVERT_CUE_RE, '');
    const clock = parseLeadingClock(stripped);
    if (!clock)
        return null;

    let source = null;
    let target = null;

    // Form 1: <clock> [in] <source> in|to <target>
    const withoutIn = clock.rest.replace(/^in\s+/i, '');
    const splitRe = /\s+(?:in|to)\s+/gi;
    let sep;
    while ((sep = splitRe.exec(withoutIn)) !== null) {
        const left = withoutIn.slice(0, sep.index);
        const right = withoutIn.slice(sep.index + sep[0].length);
        const src = resolveEndpoint(left, localTz, countryCode, find);
        const dst = src ? resolveEndpoint(right, localTz, countryCode, find) : null;
        if (src && dst) {
            source = src;
            target = dst;
            break;
        }
    }

    // Form 2: <clock> [in|to] <source> (to local time)
    if (!source) {
        const single = clock.rest.replace(/^(?:in|to)\s+/i, '');
        source = resolveEndpoint(single, localTz, countryCode, find);
        if (!source)
            return null;
        target = {local: true, name: 'your time', tz: localTz};
    }

    const sourceNow = GLib.DateTime.new_from_unix_utc(now).to_timezone(source.tz);
    const sourceDt = GLib.DateTime.new(
        source.tz,
        sourceNow.get_year(),
        sourceNow.get_month(),
        sourceNow.get_day_of_month(),
        clock.hour,
        clock.minute,
        0
    );
    if (!sourceDt)
        return null;
    const targetDt = sourceDt.to_timezone(target.tz);

    const targetClock = formatClock(targetDt, hour12);
    const sourceClock = formatClock(sourceDt, hour12);
    const title = target.local ? `${targetClock} your time` : `${targetClock} in ${target.name}`;
    const subtitle = source.local ? `${sourceClock} your time =` : `${sourceClock} in ${source.name} =`;

    const diffMin = Math.round((sourceDt.get_utc_offset() - targetDt.get_utc_offset()) / 60_000_000);
    let note;
    if (diffMin === 0) {
        note = 'Same time in both places';
    } else {
        const delta = calendarDayDelta(targetDt, sourceDt);
        const day = {'-2': '2 days earlier', '-1': 'Previous day', '0': 'Same day', '1': 'Next day', '2': '2 days later'}[delta];
        const direction = diffMin > 0 ? 'ahead' : 'behind';
        note = `${day}, ${source.name} is ${formatGap(Math.abs(diffMin))} ${direction}`;
    }

    return {kind: 'convert', title, subtitle, note, copy: targetClock};
}

// The shape of a time question, before any place is looked up.
export function timeQuestion(query) {
    const text = query.trim();
    return /^(?:what time is it|what(?:['\u2019]?s| is) the time|(?:current )?time)\s+(?:in|at)\b/i.test(text) ||
        /^(?:what time is\s+|what is\s+|what['\u2019]?s\s+)?(?:\d{1,2}:\d{2}(?:\s*[ap]\.?m\b\.?)?|\d{1,2}\s*[ap]\.?m\b\.?|noon|midnight)\s+(?:.+\s)?(?:in|to)\b/i.test(text);
}

export function timeAnswer(query, {now, localZone, hour12, countryCode = null, find = findPlace} = {}) {
    if (typeof query !== 'string')
        return null;
    const cleaned = query.trim().replace(/\s+/g, ' ').replace(/[.?!]+$/, '').trim();
    if (!cleaned)
        return null;

    const localTz = resolveTimeZone(localZone);
    if (!localTz)
        return null;

    return tryNow(cleaned, now, localTz, hour12, countryCode, find)
        ?? tryConvert(cleaned, now, localTz, hour12, countryCode, find);
}
