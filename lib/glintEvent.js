const MONTHS = new Map([
    ['jan', 1], ['january', 1], ['feb', 2], ['february', 2], ['mar', 3], ['march', 3],
    ['apr', 4], ['april', 4], ['may', 5], ['jun', 6], ['june', 6], ['jul', 7], ['july', 7],
    ['aug', 8], ['august', 8], ['sep', 9], ['sept', 9], ['september', 9],
    ['oct', 10], ['october', 10], ['nov', 11], ['november', 11], ['dec', 12], ['december', 12],
]);
const WEEKDAYS = new Map([
    ['sun', 0], ['sunday', 0], ['mon', 1], ['monday', 1], ['tue', 2], ['tues', 2], ['tuesday', 2],
    ['wed', 3], ['weds', 3], ['wednesday', 3], ['thu', 4], ['thur', 4], ['thurs', 4], ['thursday', 4],
    ['fri', 5], ['friday', 5], ['sat', 6], ['saturday', 6],
]);
const SHORT_DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const SHORT_MONTHS = ['', 'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const SAKAMOTO = [0, 3, 2, 5, 0, 3, 5, 1, 4, 6, 2, 4];

const MONTH_RE = 'january|february|march|april|may|june|july|august|september|sept|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|oct|nov|dec';
const WEEKDAY_RE = 'sunday|monday|tuesday|wednesday|thursday|friday|saturday|tues|weds|thurs|thur|sun|mon|tue|wed|thu|fri|sat';
const MERIDIEM_RE = 'a\\.m\\.|p\\.m\\.|am|pm';

const MONTH_DAY_RE = `(?<![A-Za-z\\d])(?<m1>${MONTH_RE})\\.?[ \\t]{1,3}(?<d1>\\d{1,2})(?:st|nd|rd|th)?` +
    `(?![A-Za-z\\d/]|[:.]\\d|[ \\t]{0,2}(?:${MERIDIEM_RE})(?![A-Za-z\\d]))` +
    `(?:(?:,[ \\t]{0,3}|[ \\t]{1,3})(?<y1>\\d{4})(?![A-Za-z\\d/]|[:.]\\d|-\\d))?`;
const DAY_MONTH_RE = `(?<![A-Za-z\\d/.\\-:$€£¥])(?<d2>\\d{1,2})(?:st|nd|rd|th|\\.)?[ \\t]{1,3}(?:of[ \\t]{1,3})?` +
    `(?<m2>${MONTH_RE})\\.?(?![A-Za-z\\d])` +
    `(?:(?:,[ \\t]{0,3}|[ \\t]{1,3})(?<y2>\\d{4})(?![A-Za-z\\d/]|[:.]\\d|-\\d))?`;
const ISO_DATE_RE = '(?<![A-Za-z\\d/.\\-:$€£¥])(?<iy>\\d{4})-(?<im>\\d{2})-(?<id>\\d{2})(?![A-Za-z\\d/\\-]|[:.]\\d)';
const SLASH_DATE_RE = '(?<![A-Za-z\\d/.\\-:$€£¥])(?<s1>\\d{1,2})\\/(?<s2>\\d{1,2})(?:\\/(?<sy>\\d{2,4}))?(?![A-Za-z\\d/%]|[:.]\\d)';
const DATE_TOKEN_RE = new RegExp(
    `(?:(?<![A-Za-z\\d])(?:${WEEKDAY_RE})(?:[.,]?[ \\t]{1,3}))?(?:${MONTH_DAY_RE}|${DAY_MONTH_RE}|${ISO_DATE_RE}|${SLASH_DATE_RE})` +
    `|(?<![A-Za-z\\d])(?<wd>${WEEKDAY_RE})(?![A-Za-z\\d])` +
    `|(?<![A-Za-z\\d])(?<rel>today|tonight|tomorrow)(?![A-Za-z\\d])`,
    'gi',
);

const RANGE_ATOM_RE = `(?:noon|midnight|\\d{1,2}:\\d{2}(?:[ \\t]{0,2}(?:${MERIDIEM_RE}))?|\\d{1,2}[ \\t]{0,2}(?:${MERIDIEM_RE})|2[0-3]|1\\d|[1-9])`;
const TIME_TOKEN_RE = new RegExp(
    `(?<![A-Za-z\\d])from[ \\t]{1,3}(?<fr1>${RANGE_ATOM_RE})(?:[ \\t]{1,3}to[ \\t]{1,3}|[ \\t]{0,3}[-–—][ \\t]{0,3})(?<fr2>${RANGE_ATOM_RE})(?![A-Za-z\\d/%]|[:.]\\d|-\\d)` +
    `|(?:(?<![A-Za-z\\d])(?<rPre>at[ \\t]{1,3}|@[ \\t]{0,3}))?(?<![A-Za-z\\d/.\\-:$€£¥])(?<r1>${RANGE_ATOM_RE})(?:[ \\t]{0,3}[-–—][ \\t]{0,3}|[ \\t]{1,3}to[ \\t]{1,3})(?<r2>${RANGE_ATOM_RE})(?![A-Za-z\\d/%]|[:.]\\d|-\\d)` +
    `|(?:(?<![A-Za-z\\d])(?:at[ \\t]{1,3}|@[ \\t]{0,3}))?(?<![A-Za-z\\d/.\\-:$€£¥])(?<s1>noon|midnight|\\d{1,2}:\\d{2}(?:[ \\t]{0,2}(?:${MERIDIEM_RE}))?|\\d{1,2}[ \\t]{0,2}(?:${MERIDIEM_RE}))(?![A-Za-z\\d/%]|[:.]\\d)` +
    `|(?<![A-Za-z\\d])(?:at[ \\t]{1,3}|@[ \\t]{0,3})(?<atH>\\d{1,2})(?![A-Za-z\\d/%]|[:.]\\d|-\\d)`,
    'gi',
);

const ATOM_HM_RE = /^(\d{1,2}):(\d{2})(?:[ \t]{0,2}(a\.m\.|p\.m\.|am|pm))?$/i;
const ATOM_H_MER_RE = /^(\d{1,2})[ \t]{0,2}(a\.m\.|p\.m\.|am|pm)$/i;
const ATOM_BARE_RE = /^(\d{1,2})$/;
const MIGHT_BE_EVENT_RE = new RegExp(
    `(?<![A-Za-z\\d])(?:${MONTH_RE}|${WEEKDAY_RE}|today|tonight|tomorrow)(?![A-Za-z\\d])` +
    `|(?<![A-Za-z\\d:])(?:[01]?\\d|2[0-3]):[0-5]\\d(?=(?:[ \\t]{0,2}(?:${MERIDIEM_RE}))?(?![A-Za-z\\d:]))`,
    'i',
);

const MAX_TITLE = 80;
const MAX_NOTES = 2000;
const MAX_HINT_LENGTH = 4000;
const MIN_YEAR = 1900;
const MAX_YEAR = 2999;

function isLeapYear(year) {
    return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function daysInMonth(year, month) {
    if (month === 2)
        return isLeapYear(year) ? 29 : 28;
    return [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month];
}

function isValidDate(year, month, day) {
    return Number.isInteger(year) && Number.isInteger(month) && Number.isInteger(day) &&
        year >= MIN_YEAR && year <= MAX_YEAR && month >= 1 && month <= 12 &&
        day >= 1 && day <= daysInMonth(year, month);
}

function isValidTime(hour, minute) {
    return Number.isInteger(hour) && Number.isInteger(minute) &&
        hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59;
}

function weekdayOf({year, month, day}) {
    const y = month < 3 ? year - 1 : year;
    return (y + Math.floor(y / 4) - Math.floor(y / 100) + Math.floor(y / 400) + SAKAMOTO[month - 1] + day) % 7;
}

function addDays(date, delta) {
    let {year, month, day} = date;
    day += delta;
    while (day > daysInMonth(year, month)) {
        day -= daysInMonth(year, month);
        month++;
        if (month > 12) {
            month = 1;
            year++;
        }
    }
    return {year, month, day};
}

function resolveNoYear(month, day, today) {
    const passed = month < today.month || (month === today.month && day < today.day);
    const year = passed ? today.year + 1 : today.year;
    return isValidDate(year, month, day) ? {year, month, day} : null;
}

function parseDateMatch(groups, today, dayFirst) {
    if (groups.m1) {
        const month = MONTHS.get(groups.m1.toLowerCase());
        const day = Number(groups.d1);
        if (groups.y1) {
            const year = Number(groups.y1);
            return isValidDate(year, month, day) ? {year, month, day} : null;
        }
        return resolveNoYear(month, day, today);
    }
    if (groups.m2) {
        const month = MONTHS.get(groups.m2.toLowerCase());
        const day = Number(groups.d2);
        if (groups.y2) {
            const year = Number(groups.y2);
            return isValidDate(year, month, day) ? {year, month, day} : null;
        }
        return resolveNoYear(month, day, today);
    }
    if (groups.iy) {
        const year = Number(groups.iy);
        const month = Number(groups.im);
        const day = Number(groups.id);
        return isValidDate(year, month, day) ? {year, month, day} : null;
    }
    if (groups.s1) {
        const a = Number(groups.s1);
        const b = Number(groups.s2);
        if (a < 1 || b < 1 || (a > 12 && b > 12))
            return null;
        let month, day;
        if (a > 12) {
            day = a;
            month = b;
        } else if (b > 12) {
            month = a;
            day = b;
        } else if (dayFirst) {
            day = a;
            month = b;
        } else {
            month = a;
            day = b;
        }
        if (groups.sy !== undefined) {
            if (groups.sy.length !== 2 && groups.sy.length !== 4)
                return null;
            const year = groups.sy.length === 2 ? 2000 + Number(groups.sy) : Number(groups.sy);
            return isValidDate(year, month, day) ? {year, month, day} : null;
        }
        return resolveNoYear(month, day, today);
    }
    if (groups.wd) {
        const target = WEEKDAYS.get(groups.wd.toLowerCase());
        const delta = (target - weekdayOf(today) + 7) % 7;
        return addDays(today, delta);
    }
    if (groups.rel) {
        const rel = groups.rel.toLowerCase();
        return rel === 'tomorrow' ? addDays(today, 1) : {year: today.year, month: today.month, day: today.day};
    }
    return null;
}

function findDates(text, today, dayFirst) {
    const matches = [];
    DATE_TOKEN_RE.lastIndex = 0;
    for (let match; (match = DATE_TOKEN_RE.exec(text));) {
        const date = parseDateMatch(match.groups, today, dayFirst);
        if (date)
            matches.push({start: match.index, end: match.index + match[0].length, date});
    }
    return matches;
}

function parseTimeAtom(raw) {
    const lower = raw.toLowerCase();
    if (lower === 'noon')
        return {hour: 12, minute: 0, meridiem: null, leadingZero: false, explicit: true, fixed: true};
    if (lower === 'midnight')
        return {hour: 0, minute: 0, meridiem: null, leadingZero: false, explicit: true, fixed: true};
    let m = ATOM_HM_RE.exec(raw);
    if (m) {
        const hour = Number(m[1]);
        const minute = Number(m[2]);
        const meridiem = m[3] ? (m[3][0].toLowerCase() === 'a' ? 'am' : 'pm') : null;
        if (minute > 59 || (meridiem ? (hour < 1 || hour > 12) : hour > 23))
            return null;
        return {hour, minute, meridiem, leadingZero: m[1].length === 2 && m[1][0] === '0', explicit: true, fixed: false};
    }
    m = ATOM_H_MER_RE.exec(raw);
    if (m) {
        const hour = Number(m[1]);
        if (hour < 1 || hour > 12)
            return null;
        return {hour, minute: 0, meridiem: m[2][0].toLowerCase() === 'a' ? 'am' : 'pm', leadingZero: false, explicit: true, fixed: false};
    }
    m = ATOM_BARE_RE.exec(raw);
    if (m) {
        const hour = Number(m[1]);
        if (hour < 1 || hour > 23)
            return null;
        return {hour, minute: 0, meridiem: null, leadingZero: m[1].length === 2 && m[1][0] === '0', explicit: false, fixed: false};
    }
    return null;
}

function resolveAtom(atom, inheritedMeridiem = null) {
    if (atom.fixed)
        return {hour: atom.hour, minute: atom.minute};
    const meridiem = atom.meridiem ?? (atom.hour >= 1 && atom.hour <= 12 ? inheritedMeridiem : null);
    if (meridiem) {
        if (atom.hour < 1 || atom.hour > 12)
            return null;
        const hour = meridiem === 'am' ? (atom.hour === 12 ? 0 : atom.hour) : (atom.hour === 12 ? 12 : atom.hour + 12);
        return {hour, minute: atom.minute};
    }
    if (atom.leadingZero || atom.hour === 0 || atom.hour >= 13)
        return {hour: atom.hour, minute: atom.minute};
    const hour = atom.hour >= 7 && atom.hour <= 11 ? atom.hour : (atom.hour === 12 ? 12 : atom.hour + 12);
    return {hour, minute: atom.minute};
}

function compareTime(a, b) {
    return (a.hour - b.hour) * 60 + (a.minute - b.minute);
}

function resolveRange(rawStart, rawEnd, requireExplicit) {
    const a1 = parseTimeAtom(rawStart);
    const a2 = parseTimeAtom(rawEnd);
    if (!a1 || !a2 || (requireExplicit && !a1.explicit && !a2.explicit))
        return null;
    let end = resolveAtom(a2);
    const inheritedStart = resolveAtom(a1, a2.meridiem);
    const start = compareTime(inheritedStart, end) <= 0 ? inheritedStart : resolveAtom(a1);
    if (a1.meridiem && !a2.meridiem && !a2.leadingZero) {
        const inherited = resolveAtom(a2, a1.meridiem);
        if (compareTime(inherited, start) > 0)
            end = inherited;
    }
    if (end && compareTime(end, start) <= 0)
        end = null;
    return {start, end};
}

function findTimes(text) {
    const matches = [];
    TIME_TOKEN_RE.lastIndex = 0;
    for (let match; (match = TIME_TOKEN_RE.exec(text));) {
        const g = match.groups;
        let parsed = null;
        let isRange = false;
        if (g.fr1) {
            parsed = resolveRange(g.fr1, g.fr2, false);
            isRange = true;
        } else if (g.r1) {
            parsed = resolveRange(g.r1, g.r2, !g.rPre);
            isRange = true;
        } else if (g.s1) {
            const atom = parseTimeAtom(g.s1);
            if (atom)
                parsed = {start: resolveAtom(atom), end: null};
        } else if (g.atH) {
            const atom = parseTimeAtom(g.atH);
            if (atom)
                parsed = {start: resolveAtom(atom), end: null};
        }
        if (parsed && parsed.start)
            matches.push({start: match.index, end: match.index + match[0].length, time: parsed, isRange});
    }
    return matches;
}

const EDGE_CHARS = new Set([' ', '\t', '\r', '\n', '@', ':', '-', '–', '—', ',']);
const EDGE_WORDS = new Set(['at', 'on', 'from']);

function isWordChar(ch) {
    return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9');
}

function stripEdgeNoise(text, stripWords) {
    let start = 0;
    let end = text.length;
    while (start < end) {
        while (start < end && EDGE_CHARS.has(text[start]))
            start++;
        while (end > start && EDGE_CHARS.has(text[end - 1]))
            end--;
        if (!stripWords)
            break;
        let changed = false;
        let wordEnd = start;
        while (wordEnd < end && isWordChar(text[wordEnd]))
            wordEnd++;
        if (wordEnd > start && (wordEnd === end || EDGE_CHARS.has(text[wordEnd])) &&
            EDGE_WORDS.has(text.slice(start, wordEnd).toLowerCase())) {
            start = wordEnd;
            changed = true;
        }
        let wordStart = end;
        while (wordStart > start && isWordChar(text[wordStart - 1]))
            wordStart--;
        if (wordStart < end && (wordStart === start || EDGE_CHARS.has(text[wordStart - 1])) &&
            EDGE_WORDS.has(text.slice(wordStart, end).toLowerCase())) {
            end = wordStart;
            changed = true;
        }
        if (!changed)
            break;
    }
    return text.slice(start, end);
}

function expandLeadingPreposition(text, spanStart) {
    let i = spanStart;
    while (i > 0 && (text[i - 1] === ' ' || text[i - 1] === '\t'))
        i--;
    if (i === spanStart)
        return spanStart;
    let wordStart = i;
    while (wordStart > 0 && isWordChar(text[wordStart - 1]))
        wordStart--;
    const word = text.slice(wordStart, i).toLowerCase();
    if (word === 'on' && (wordStart === 0 || !isWordChar(text[wordStart - 1])))
        return wordStart;
    return spanStart;
}

function extractTitleAndNotes(text, spans) {
    const sorted = [...spans].sort((a, b) => a.start - b.start);
    let remainder = '';
    let cursor = 0;
    let spanAtEnd = false;
    for (const span of sorted) {
        const before = text.slice(cursor, span.start);
        const afterChar = text[span.end];
        const needSpace = before.length > 0 && afterChar !== undefined &&
            isWordChar(before[before.length - 1]) && isWordChar(afterChar);
        remainder += before + (needSpace ? ' ' : '');
        cursor = span.end;
    }
    const tail = text.slice(cursor);
    if (!tail.trim())
        spanAtEnd = true;
    remainder += tail;

    // Trim leading separators left by a date or time at the start so splitting finds the real title.
    let lead = 0;
    while (lead < remainder.length && EDGE_CHARS.has(remainder[lead]))
        lead++;
    remainder = remainder.slice(lead);

    // Split at the first comma, line break, " - " or " – ".
    const splitMatch = /(?:,|\r?\n|[ \t]+[-–][ \t]+)/.exec(remainder);
    const rawTitle = splitMatch ? remainder.slice(0, splitMatch.index) : remainder;
    const rawNotes = splitMatch ? remainder.slice(splitMatch.index + splitMatch[0].length) : '';

    let title = stripEdgeNoise(rawTitle.replace(/[ \t]+/g, ' '), true);
    if ([...title].length > MAX_TITLE)
        title = [...title].slice(0, MAX_TITLE).join('').trim();
    if (!title)
        title = 'New event';

    let notes = rawNotes.replace(/\r\n?/g, '\n').replace(/[ \t]+/g, ' ');
    let noteStart = 0;
    while (noteStart < notes.length && EDGE_CHARS.has(notes[noteStart]))
        noteStart++;
    notes = notes.slice(noteStart).trimEnd();
    if (spanAtEnd)
        notes = stripEdgeNoise(notes, false);
    if (notes) {
        notes = notes.replace(/^\p{Ll}/u, ch => ch.toUpperCase());
        if ([...notes].length > MAX_NOTES)
            notes = [...notes].slice(0, MAX_NOTES).join('').trimEnd();
    }
    return {title, notes};
}

export function parseEvent(text, today, {dayFirst = false} = {}) {
    if (typeof text !== 'string' || !text || !today || !isValidDate(today.year, today.month, today.day))
        return null;
    const dates = findDates(text, today, dayFirst);
    if (dates.length !== 1)
        return null;
    const dateMatch = dates[0];
    const masked = text.slice(0, dateMatch.start) + '\0'.repeat(dateMatch.end - dateMatch.start) + text.slice(dateMatch.end);
    const times = findTimes(masked);
    if (times.length > 1)
        return null;
    const spans = [{start: expandLeadingPreposition(text, dateMatch.start), end: dateMatch.end}];
    let start = null;
    let end = null;
    if (times.length === 1) {
        spans.push({start: times[0].start, end: times[0].end});
        start = times[0].time.start;
        end = times[0].time.end;
    }
    const {title, notes} = extractTitleAndNotes(text, spans);
    return {title, date: dateMatch.date, start, end, notes};
}

export function mightBeEvent(text) {
    if (typeof text !== 'string' || !text || text.length > MAX_HINT_LENGTH * 2 || [...text].length > MAX_HINT_LENGTH)
        return false;
    return MIGHT_BE_EVENT_RE.test(text);
}

export function parseDateField(text, today, {dayFirst = false} = {}) {
    if (typeof text !== 'string' || !today || !isValidDate(today.year, today.month, today.day))
        return null;
    const trimmed = text.trim();
    if (!trimmed)
        return null;
    const dates = findDates(trimmed, today, dayFirst);
    if (dates.length !== 1 || dates[0].start !== 0 || dates[0].end !== trimmed.length)
        return null;
    return dates[0].date;
}

export function time24(text) {
    const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(text);
    return match ? {hour: Number(match[1]), minute: Number(match[2])} : null;
}

export function parseTimeField(text, use24h = false) {
    if (typeof text !== 'string')
        return null;
    const trimmed = text.trim();
    const time = use24h ? time24(trimmed) : null;
    if (time)
        return time;
    if (!trimmed)
        return null;
    const times = findTimes(trimmed);
    if (times.length !== 1 || times[0].start !== 0 || times[0].end !== trimmed.length || times[0].isRange)
        return null;
    return times[0].time.start;
}

export function formatDateField(date, today = null) {
    if (!date || !isValidDate(date.year, date.month, date.day))
        return '';
    const base = `${SHORT_DAYS[weekdayOf(date)]}, ${SHORT_MONTHS[date.month]} ${date.day}`;
    const currentYear = typeof today === 'number' ? today : today?.year;
    return currentYear !== undefined && date.year !== currentYear ? `${base}, ${date.year}` : base;
}

export function formatTimeField(time, use24h = false) {
    if (!time || !isValidTime(time.hour, time.minute))
        return '';
    const mm = String(time.minute).padStart(2, '0');
    if (use24h)
        return `${String(time.hour).padStart(2, '0')}:${mm}`;
    const period = time.hour < 12 ? 'AM' : 'PM';
    return `${time.hour % 12 || 12}:${mm} ${period}`;
}

export function normalizeEventField(key, text, value, today, use24h) {
    if (!value)
        return {text, review: false};
    const formatted = key === 'date' ? formatDateField(value, today) : formatTimeField(value, use24h);
    return {text: formatted, review: key === 'date' && value.year !== today.year && formatted !== text};
}
