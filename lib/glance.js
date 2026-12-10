import {isAllDay} from './widgets/upNextData.js';

const MINUTE = 60_000;
const SOON = 30 * MINUTE;
const NOW = 10 * MINUTE;
const DAY = 24 * 60 * MINUTE;

function timedEvent(event) {
    return !isAllDay(event) && event.end - event.date <= DAY;
}

function eventNowEnds(event) {
    return Math.min(+event.date + NOW, +event.end);
}

// The Focus settings store the phase duration in minutes and the deadline in realtime microseconds.
export function glanceState({now, events, focus = null}) {
    let soon = null, current = null;
    for (const event of events) {
        if (!timedEvent(event))
            continue;
        if (event.date > now) {
            if (event.date - now <= SOON && (!soon || event.date < soon.date))
                soon = event;
        } else if (now < eventNowEnds(event) && (!current || event.date < current.date)) {
            current = event;
        }
    }
    if (soon)
        return {kind: 'event-soon', event: soon, minutes: Math.max(1, Math.ceil((soon.date - now) / MINUTE))};
    if (focus && focus.duration > 0 && focus.endTime > now * 1000) {
        const {phase, endTime, duration} = focus;
        const remaining = (endTime - now * 1000) / (MINUTE * 1000);
        return {kind: 'focus', phase, endTime, duration, fraction: Math.min(1, remaining / duration),
            minutes: Math.ceil(remaining)};
    }
    return current ? {kind: 'event-now', event: current} : null;
}

// Countdown text follows the wall clock. The one-shot only wakes at a change of winner.
export function nextGlanceChange(input, state = glanceState(input)) {
    if (state?.kind === 'event-soon')
        return new Date(+state.event.date);

    let next = Infinity;
    if (state?.kind === 'event-now')
        next = eventNowEnds(state.event);
    else if (state?.kind === 'focus')
        next = Math.ceil(state.endTime / 1000);

    for (const event of input.events) {
        const soon = +event.date - SOON;
        if (soon > input.now && soon < next && timedEvent(event))
            next = soon;
    }
    return Number.isFinite(next) ? new Date(next) : null;
}

export function glanceTexts(state, {hideDetails, hideLockDetails = hideDetails, formatTime}) {
    if (!state) {
        return {clock: '', lock: '', clockTitle: '', clockStatus: '', lockTitle: '', lockStatus: '',
            calendarTitle: '', calendarStatus: '', widgetTitle: '', widgetStatus: '', widgetHeadline: '', widgetDetail: ''};
    }

    const {minutes} = state;
    if (state.kind === 'focus') {
        const title = state.phase === 'focus' ? 'Focus' : 'Break';
        const status = `${minutes} min left`;
        const headline = `${title} · ${minutes} min left`;
        const detail = `Ends at ${formatTime(new Date(state.endTime / 1000))}`;
        return {clock: '', lock: '', clockTitle: '', clockStatus: '', lockTitle: '', lockStatus: '',
            calendarTitle: headline, calendarStatus: detail,
            widgetTitle: 'Focus', widgetStatus: status, widgetHeadline: `Focus · ${minutes} min left`, widgetDetail: detail};
    }
    const title = state.event.summary || 'Event';
    const start = formatTime(state.event.date);
    const end = formatTime(state.event.end);
    const detail = `${start} – ${end}`;
    if (state.kind === 'event-now') {
        return {
            clock: hideDetails ? 'now' : `${title} · now`,
            lock: hideLockDetails ? 'Event now' : `${title} now`,
            clockTitle: hideDetails ? '' : title, clockStatus: hideDetails ? 'now' : '· now',
            lockTitle: hideLockDetails ? '' : title, lockStatus: hideLockDetails ? 'Event now' : 'now',
            calendarTitle: title, calendarStatus: `Now · until ${end}`,
            widgetTitle: title, widgetStatus: 'Now', widgetHeadline: `${title} now`, widgetDetail: detail,
        };
    }
    return {
        clock: hideDetails ? `in ${minutes} min` : `${title} · in ${minutes} min`,
        lock: hideLockDetails ? `Event in ${minutes} min` : `${title} in ${minutes} min`,
        clockTitle: hideDetails ? '' : title, clockStatus: hideDetails ? `in ${minutes} min` : `· in ${minutes} min`,
        lockTitle: hideLockDetails ? '' : title, lockStatus: hideLockDetails ? `Event in ${minutes} min` : `in ${minutes} min`,
        calendarTitle: title, calendarStatus: `In ${minutes} min · ${start}`,
        widgetTitle: title, widgetStatus: `In ${minutes} min`, widgetHeadline: `${title} in ${minutes} min`, widgetDetail: detail,
    };
}

export function sameGlanceWinner(previous, current) {
    if (previous === current)
        return true;
    if (previous?.kind !== current?.kind)
        return false;
    if (current.kind === 'focus')
        return previous.phase === current.phase && previous.endTime === current.endTime &&
            previous.duration === current.duration;
    return previous.event.id === current.event.id && +previous.event.date === +current.event.date &&
        +previous.event.end === +current.event.end;
}
