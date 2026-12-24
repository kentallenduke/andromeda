import GLib from 'gi://GLib';

// GNOME stores these UserState values in its history format.
const ACTIVE = 1;
const DAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export const BREAK_TYPES = {
    eyesight: {name: 'Eyes', pill: 'Rest your eyes', icon: 'view-reveal-symbolic'},
    movement: {name: 'Move', pill: 'Move around', icon: 'andromeda-break-movement-symbolic'},
};

export function dayTotals(transitions, now, timezone) {
    const local = GLib.DateTime.new_from_unix_utc(Math.floor(now)).to_timezone(timezone);
    const date = GLib.DateTime.new_utc(local.get_year(), local.get_month(), local.get_day_of_month(), 0, 0, 0);
    const days = Array.from({length: 8}, (_, i) => {
        const day = date.add_days(i - 6);
        const midnight = GLib.DateTime.new(timezone, day.get_year(), day.get_month(), day.get_day_of_month(), 0, 0, 0);
        return {name: DAY_NAMES[day.get_day_of_week() - 1], start: midnight.to_unix(), seconds: 0};
    });
    const first = days[0].start;
    const stretches = [];
    const record = (start, end) => {
        start = Math.max(start, first);
        end = Math.min(end, now);
        if (end > start)
            stretches.push([start, end]);
    };
    let start = transitions[0]?.oldState === ACTIVE ? first : null;
    for (const transition of transitions) {
        if (!Number.isFinite(transition.wallTimeSecs))
            continue;
        if (transition.newState === ACTIVE) {
            start = transition.wallTimeSecs;
        } else if (transition.oldState === ACTIVE && start !== null) {
            record(start, transition.wallTimeSecs);
            start = null;
        }
    }
    if (start !== null)
        record(start, now);

    // Pair transitions in recording order, then avoid counting overlapping wall
    // time twice if the clock jumped back between stretches.
    let countedThrough = first;
    for (const [from, to] of stretches.sort((a, b) => a[0] - b[0])) {
        for (let i = 0; i < days.length - 1; i++) {
            const lo = Math.max(from, countedThrough, days[i].start);
            const hi = Math.min(to, days[i + 1].start);
            days[i].seconds += Math.max(0, hi - lo);
        }
        countedThrough = Math.max(countedThrough, to);
    }
    return days.slice(0, -1);
}

export function durationParts(seconds) {
    const minutes = Math.floor(seconds / 60);
    return {hours: Math.floor(minutes / 60), minutes: minutes % 60};
}

export function durationText(seconds) {
    const {hours, minutes} = durationParts(seconds);
    if (!hours) return `${minutes} min`;
    return minutes ? `${hours} hr ${minutes} min` : `${hours} hr`;
}

function clockText(seconds) {
    const {hours, minutes} = durationParts(seconds);
    return `${hours}:${String(minutes).padStart(2, '0')}`;
}

export function screenTimeState({transitions, historyEnabled, limitEnabled, limitSeconds, now, timezone}) {
    if (!Array.isArray(transitions) || historyEnabled === null)
        return {message: "Screen time isn't available", action: ''};
    if (!historyEnabled)
        return {message: 'Screen time is off', action: 'Turn on'};
    return screenTimeSummary(dayTotals(transitions, now, timezone), limitEnabled ? limitSeconds : null);
}

export function screenTimeSummary(days, limit) {
    const today = days.at(-1).seconds;
    const previous = days.slice(0, -1).filter(day => day.seconds > 0);
    const average = previous.length ? previous.reduce((sum, day) => sum + day.seconds, 0) / previous.length : null;
    const reached = limit !== null && today >= limit;
    const remaining = limit === null ? 0 : Math.ceil(Math.max(0, limit - today) / 60) * 60;
    return {message: '', days, today, average, limit, reached,
        scale: Math.max(limit ?? 0, ...days.map(day => day.seconds)),
        fraction: limit === null ? null : reached ? 1 : today / limit,
        time: clockText(today),
        ofLimit: limit === null ? '' : `of ${durationText(limit)}`,
        limitLabel: limit === null ? '' : `${durationText(limit)} limit`,
        left: limit === null ? '' : reached ? 'Limit reached' : `${durationText(remaining)} left`,
        compactLeft: limit === null ? '' : reached ? 'Limit reached' : `${clockText(remaining)} left`,
        averageLabel: average === null ? '' : `Daily average ${durationText(average)}`};
}

export function breakState(selected, schedule, now) {
    const types = Object.keys(BREAK_TYPES).filter(type => selected.includes(type));
    if (!types.length)
        return {message: 'Breaks are off', action: 'Set up', rows: []};
    if (!schedule || types.some(type => !schedule[type]))
        return {message: "Breaks aren't available", action: '', rows: []};
    return {message: '', rows: types.map(type => {
        const {due, interval, taking} = schedule[type];
        const left = Math.max(0, due - now);
        const text = durationText(Math.ceil(left / 60) * 60);
        return {type, fraction: interval ? Math.min(1, left / interval) : 0,
            text: taking ? 'On break' : left ? text : 'Due now',
            pillText: taking ? 'On break' : left ? `In ${text}` : 'Due now'};
    })};
}

export function screenTimeView({w, h}, limit) {
    if (w >= 4) return h >= 3 ? 'detail' : 'wide';
    return limit === null ? 'week' : 'ring';
}

// Rows arrive in priority order with their measured sizes. A row that can't
// fit leaves its space available for the next row.
export function fitRows(rows, width, height, gap = 0) {
    const fits = [];
    for (const row of rows) {
        const needed = row.height + (fits.length ? gap : 0);
        if (row.width <= width && needed <= height) {
            fits.push(row);
            height -= needed;
        }
    }
    return fits;
}

export function dialTextScale(rows, diameter) {
    let y = -rows.reduce((sum, row) => sum + row.height, 0) / 2;
    let extent = 0;
    for (const row of rows) {
        extent = Math.max(extent, Math.hypot(row.width / 2, y), Math.hypot(row.width / 2, y + row.height));
        y += row.height;
    }
    return Math.min(1, diameter * 0.4 / extent);
}

export function chartParts({view, days, limit, width, height, scale}) {
    const full = view === 'detail';
    const dayHeight = Math.max(...days.map(row => row.height));
    const dayNames = days.every(row => row.width + scale <= width / days.length) && height >= dayHeight + 18 * scale;
    const barsRoom = height - (dayNames ? dayHeight + 6 * scale : 0);
    const limitLabel = full && limit.width <= width && barsRoom >= limit.height + 12 * scale;
    const barHeight = Math.min(barsRoom - (limitLabel ? limit.height : 0),
        (full ? 108 : view === 'wide' ? 66 : 76) * scale);
    return {dayNames, dayHeight, limitLabel, barHeight: barHeight >= 8 * scale ? barHeight : 0};
}

export function sideBySideBreaks(spans, rows, width, height, gap) {
    return spans.w >= 3 && rows.length === 2 &&
        rows[0].width + rows[1].width + gap <= width && rows.every(row => row.height <= height);
}
