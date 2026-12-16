import {flightInfo} from './flightEvent.js';
import {timedEvent} from './widgets/upNextData.js';

const MINUTE = 60_000;
const SOON = 30 * MINUTE;
const NOW = 10 * MINUTE;
const FLIGHT_SOON = 3 * 60 * MINUTE;
const CALENDAR_ICON = 'x-office-calendar-symbolic';

function eventNowEnds(event) {
    return Math.min(+event.date + NOW, +event.end);
}

// The Focus settings store the phase duration in minutes and the deadline in realtime microseconds.
export function glanceState({now, events, focus = null}) {
    let soon = null, current = null;
    let departing = null, landing = null;
    for (const event of events) {
        const flight = flightInfo(event);
        if (flight) {
            if (event.date > now) {
                if (event.date - now <= FLIGHT_SOON && (!departing || event.date < departing.event.date))
                    departing = {kind: 'flight-departs', event, flight};
            } else if (now < event.end && (!landing || event.date < landing.event.date)) {
                landing = {kind: 'flight-lands', event, flight, minutes: Math.ceil((event.end - now) / MINUTE)};
            }
            continue;
        }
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
    if (departing && !landing)
        return departing;
    if (focus && focus.duration > 0 && focus.endTime > now * 1000) {
        const {phase, endTime, duration} = focus;
        const remaining = (endTime - now * 1000) / (MINUTE * 1000);
        return {kind: 'focus', phase, endTime, duration, fraction: Math.min(1, remaining / duration),
            minutes: Math.ceil(remaining)};
    }
    return current ? {kind: 'event-now', event: current} : landing;
}

// Countdown text follows the wall clock. Flight edges can unblock another flight even when neither wins.
export function nextGlanceChange(input, state = glanceState(input)) {
    let next = Infinity;
    const eventSoon = state?.kind === 'event-soon';
    if (eventSoon)
        next = +state.event.date;
    else if (state?.kind === 'event-now')
        next = eventNowEnds(state.event);
    else if (state?.kind === 'focus')
        next = Math.ceil(state.endTime / 1000);

    for (const event of input.events) {
        if (flightInfo(event)) {
            for (const edge of [+event.date - FLIGHT_SOON, +event.date, +event.end]) {
                if (edge > input.now && edge < next)
                    next = edge;
            }
        } else if (!eventSoon && timedEvent(event)) {
            const soon = +event.date - SOON;
            if (soon > input.now && soon < next)
                next = soon;
        }
    }
    return Number.isFinite(next) ? new Date(next) : null;
}

function flightTimeLeft(minutes, short = false) {
    if (minutes < 60)
        return `${minutes} min`;
    const hours = Math.floor(minutes / 60);
    const remainder = minutes % 60;
    if (short)
        return remainder ? `${hours}h ${remainder}m` : `${hours}h`;
    return remainder ? `${hours} hr ${remainder} min` : `${hours} hr`;
}

function flightTexts(state, hideDetails, hideLockDetails, formatTime) {
    const {city, number} = state.flight;
    const title = `Flight to ${city}`;
    const departs = state.kind === 'flight-departs';
    const time = formatTime(departs ? state.event.date : state.event.end);
    const left = departs ? '' : flightTimeLeft(state.minutes);
    const flightIcon = departs ? 'andromeda-flight-takeoff-symbolic' : 'andromeda-flight-land-symbolic';
    const status = departs ? time : `${flightTimeLeft(state.minutes, true)} left`;
    const widgetAccessibleStatus = departs ? `Departs ${time}` : `Lands in ${left}`;
    const detail = departs ? `${number} · Departs ${time}` : `${number} · Lands in ${left}`;
    return {
        clock: hideDetails ? (departs ? `at ${time}` : `until ${time}`)
            : (departs ? `${city} · departs ${time}` : `${city} · lands in ${left}`),
        lock: hideLockDetails ? (departs ? `Event at ${time}` : `Event until ${time}`)
            : (departs ? `Flight to ${city} departs ${time}` : `Flight to ${city} lands in ${left}`),
        clockTitle: hideDetails ? '' : city,
        clockStatus: hideDetails ? (departs ? `at ${time}` : `until ${time}`)
            : (departs ? `· departs ${time}` : `· lands in ${left}`),
        lockTitle: hideLockDetails ? '' : title,
        lockStatus: hideLockDetails ? (departs ? `Event at ${time}` : `Event until ${time}`)
            : (departs ? `departs ${time}` : `lands in ${left}`),
        clockIcon: hideDetails ? CALENDAR_ICON : flightIcon,
        lockIcon: hideLockDetails ? CALENDAR_ICON : flightIcon,
        flightIcon,
        calendarTitle: title, calendarStatus: detail,
        widgetTitle: title, widgetStatus: status, widgetAccessibleStatus, widgetHeadline: title, widgetDetail: detail,
    };
}

export function glanceTexts(state, {hideDetails, hideLockDetails = hideDetails, formatTime}) {
    if (!state) {
        return {clock: '', lock: '', clockTitle: '', clockStatus: '', lockTitle: '', lockStatus: '',
            clockIcon: '', lockIcon: '',
            calendarTitle: '', calendarStatus: '', widgetTitle: '', widgetStatus: '', widgetHeadline: '', widgetDetail: ''};
    }

    const {minutes} = state;
    if (state.kind === 'focus') {
        const title = state.phase === 'focus' ? 'Focus' : 'Break';
        const status = `${minutes} min left`;
        const headline = `${title} · ${minutes} min left`;
        const detail = `Ends at ${formatTime(new Date(state.endTime / 1000))}`;
        return {clock: '', lock: '', clockTitle: '', clockStatus: '', lockTitle: '', lockStatus: '',
            clockIcon: '', lockIcon: '',
            calendarTitle: headline, calendarStatus: detail,
            widgetTitle: 'Focus', widgetStatus: status, widgetHeadline: `Focus · ${minutes} min left`, widgetDetail: detail};
    }
    if (state.flight)
        return flightTexts(state, hideDetails, hideLockDetails, formatTime);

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
            clockIcon: CALENDAR_ICON, lockIcon: CALENDAR_ICON,
            calendarTitle: title, calendarStatus: `Now · until ${end}`,
            widgetTitle: title, widgetStatus: 'Now', widgetHeadline: `${title} now`, widgetDetail: detail,
        };
    }
    return {
        clock: hideDetails ? `in ${minutes} min` : `${title} · in ${minutes} min`,
        lock: hideLockDetails ? `Event in ${minutes} min` : `${title} in ${minutes} min`,
        clockTitle: hideDetails ? '' : title, clockStatus: hideDetails ? `in ${minutes} min` : `· in ${minutes} min`,
        lockTitle: hideLockDetails ? '' : title, lockStatus: hideLockDetails ? `Event in ${minutes} min` : `in ${minutes} min`,
        clockIcon: CALENDAR_ICON, lockIcon: CALENDAR_ICON,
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
