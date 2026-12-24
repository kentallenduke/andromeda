import {boardingTime} from './boardingTime.js';
import {bookingInfo, glanceEventTitle, hotelStages} from './bookingEvent.js';
import {glanceAlarms, glanceTimers} from './clockGlance.js';
import {flightInfo} from './flightEvent.js';
import {glanceWeather, nextGlanceWeatherEdge} from './glanceWeather.js';
import {timedEvent} from './calendarEvent.js';
import {glancePhoneEvents, lowGlancePhone} from './phoneGlance.js';
import {TRAVEL_LEAD, travelModeWords} from './travelTime.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const SOON = 30 * MINUTE;
const NOW = 10 * MINUTE;
const FLIGHT_SOON = 3 * HOUR;
const BOARDING_SOON = 15 * MINUTE;
const CALENDAR_ICON = 'x-office-calendar-symbolic';
const TAKEOFF_ICON = 'andromeda-flight-takeoff-symbolic';
const LAND_ICON = 'andromeda-flight-land-symbolic';
const RESTAURANT_ICON = 'andromeda-restaurant-symbolic';
const LEAVE_ICON = 'mark-location-symbolic';
const SHORT_TITLE = 24;

function eventNowEnds(event) {
    return Math.min(+event.date + NOW, +event.end);
}

const minutesUntil = (time, now) => Math.ceil((time - now) / MINUTE);

// The Focus settings store the phase duration in minutes and the deadline in realtime microseconds.
function focusState(focus, now) {
    if (!focus || !(focus.duration > 0 && focus.endTime > now * 1000))
        return null;
    const {phase, endTime, duration} = focus;
    const remaining = (endTime - now * 1000) / (MINUTE * 1000);
    return {kind: 'focus', phase, endTime, duration, fraction: Math.min(1, remaining / duration),
        minutes: Math.ceil(remaining)};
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
    const flightIcon = departs ? TAKEOFF_ICON : LAND_ICON;
    const status = departs ? time : `${flightTimeLeft(state.minutes, true)} left`;
    const widgetAccessibleStatus = departs ? `Departs ${time}` : `Lands in ${left}`;
    const detail = departs ? `${number} · Departs ${time}` : `${number} · Lands in ${left}`;
    const estimate = departs && !state.boarding ? formatTime(new Date(+state.event.date - 40 * MINUTE)) : '';
    return {
        clockTitle: hideDetails ? '' : city,
        clockStatus: hideDetails ? (departs ? `at ${time}` : `until ${time}`)
            : (departs ? `· departs ${time}` : `· lands in ${left}`),
        lockTitle: hideLockDetails ? '' : title,
        lockStatus: hideLockDetails ? (departs ? `Event at ${time}` : `Event until ${time}`)
            : (departs ? `departs ${time}` : `lands in ${left}`),
        clockIcon: hideDetails ? CALENDAR_ICON : flightIcon,
        lockIcon: hideLockDetails ? CALENDAR_ICON : flightIcon,
        icon: flightIcon,
        calendarTitle: title, calendarStatus: detail,
        widgetTitle: title, widgetStatus: status, widgetAccessibleStatus, widgetHeadline: departs ? `Flight to ${city} at ${time}` : title,
        widgetDetail: estimate ? `${number} · Boards about ${estimate}` : detail,
    };
}

function coreStateTexts(state, {hideDetails, hideLockDetails = hideDetails, formatTime}) {
    if (!state) {
        return {clockTitle: '', clockStatus: '', lockTitle: '', lockStatus: '',
            clockIcon: '', lockIcon: '',
            calendarTitle: '', calendarStatus: '', widgetTitle: '', widgetStatus: '', widgetHeadline: '', widgetDetail: ''};
    }

    const {minutes} = state;
    if (state.kind === 'focus') {
        const title = state.phase === 'focus' ? 'Focus' : 'Break';
        const status = `${minutes} min left`;
        const headline = `${title} · ${minutes} min left`;
        const detail = `Ends at ${formatTime(new Date(state.endTime / 1000))}`;
        return {clockTitle: '', clockStatus: '', lockTitle: '', lockStatus: '',
            clockIcon: '', lockIcon: '',
            calendarTitle: headline, calendarStatus: detail,
            widgetTitle: 'Focus', widgetStatus: status, widgetHeadline: `Focus · ${minutes} min left`, widgetDetail: detail};
    }
    if (state.flight)
        return flightTexts(state, hideDetails, hideLockDetails, formatTime);

    const title = glanceEventTitle(state.event, state.booking);
    const icon = state.booking?.restaurant ? RESTAURANT_ICON : '';
    const badgeIcon = icon && !hideDetails ? icon : CALENDAR_ICON;
    const lockIcon = icon && !hideLockDetails ? icon : CALENDAR_ICON;
    const start = formatTime(state.event.date);
    const end = formatTime(state.event.end);
    const range = `${start} – ${end}`;
    const detail = state.place ? `${state.place} · ${range}` : range;
    if (state.kind === 'event-now') {
        return {
            clockTitle: hideDetails ? '' : title, clockStatus: hideDetails ? 'now' : '· now',
            lockTitle: hideLockDetails ? '' : title, lockStatus: hideLockDetails ? 'Event now' : 'now',
            clockIcon: badgeIcon, lockIcon, icon,
            calendarTitle: title, calendarStatus: `Now · until ${end}`,
            widgetTitle: title, widgetStatus: 'Now', widgetHeadline: `${title} now`, widgetDetail: detail,
        };
    }
    return {
        clockTitle: hideDetails ? '' : title, clockStatus: hideDetails ? `in ${minutes} min` : `· in ${minutes} min`,
        lockTitle: hideLockDetails ? '' : title, lockStatus: hideLockDetails ? `Event in ${minutes} min` : `in ${minutes} min`,
        clockIcon: badgeIcon, lockIcon, icon,
        calendarTitle: title, calendarStatus: `In ${minutes} min · ${state.place || start}`,
        calendarStatusLead: state.place ? `In ${minutes} min` : '',
        widgetTitle: title, widgetStatus: `In ${minutes} min`, widgetHeadline: `${title} in ${minutes} min`, widgetDetail: detail,
    };
}

const RANK = new Map([
    'alert-danger', 'boarding', 'leave', 'event-soon', 'timer', 'flight-departs', 'focus', 'event-now', 'event-ending',
    'flight-lands', 'alert-new', 'leave-ahead', 'event-ahead', 'phone-low', 'weather', 'alert',
    'hotel-in', 'hotel-out', 'travel-offer',
    'flight-today', 'alert-notice', 'tomorrow', 'alarm',
].map((kind, i) => [kind, i]));

const localDay = (date, offset = 0, hour = 0) =>
    +new Date(date.getFullYear(), date.getMonth(), date.getDate() + offset, hour);

export function glanceEvent(state) {
    return state?.next ?? state?.event;
}

export function glanceCanOpen(state) {
    return !!state && !['timer', 'alarm', 'phone-low'].includes(state.kind);
}

export function glanceFooterEvent(events, {state, secondary, now}, calendarNow, isDismissed) {
    if (!state)
        return null;
    const time = Math.max(now, calendarNow);
    const first = glanceEvent(state)?.id;
    const second = glanceEvent(secondary)?.id;
    return events.find(event => event.date > time &&
        event.id !== first && event.id !== second && !isDismissed(event));
}

export function glanceDismissKey(state) {
    if (state.alert) {
        // Its end isn't part of the key: only a later one brings a dismissed alert back.
        const {id, level} = state.alert;
        return JSON.stringify(['alert', id, level]);
    }
    if (state.kind === 'focus')
        return null;
    if (state.kind === 'weather')
        return JSON.stringify(['weather', state.weather.wet]);
    if (state.kind === 'timer')
        return JSON.stringify(['timer', state.deadline]);
    if (state.kind === 'alarm')
        return JSON.stringify(['alarm', state.ring]);
    const event = glanceEvent(state);
    if (state.kind === 'phone-low')
        return JSON.stringify(['phone-low', state.phone.id, event.id, +event.date, +event.end]);
    if (state.kind === 'travel-offer')
        return JSON.stringify(['travel-offer', event.id, +event.date, state.location]);
    const kind = state.next ? state.nextFlightStage || 'event' : state.flight || state.booking?.hotel ? state.kind : 'event';
    return JSON.stringify([kind, event.id, +event.date, +event.end]);
}

export function glanceDismissExpiry(state) {
    const end = state.alert?.end ?? state.expiry ?? state.deadline ?? state.ring ??
        (state.kind === 'weather' ? state.weather.expiry :
            state.kind === 'phone-low' || state.kind === 'travel-offer' ? state.event.date : glanceEvent(state).end);
    return Math.ceil(end / 1000);
}

function rankedGlance({now, events, alerts = [], details = new Map(), weather = null, focus = null,
    clocks = [], phones = [], dismissed = null}, noteEdge) {
    const bookings = events.map(event => ({event, booking: bookingInfo(event)}));
    const entries = bookings.filter(({event, booking}) => !booking?.hotel && timedEvent(event) && event.end >= event.date)
        .sort((a, b) => a.event.date - b.event.date)
        .map(entry => ({...entry, flight: flightInfo(entry.event), details: details.get(entry.event.id)}));
    const candidates = [];
    const days = new Set();
    const firstCheckIns = new Map();
    const todayEnds = localDay(now, 1);
    const dayAfterTomorrow = localDay(now, 2);
    let previewStart = localDay(now, 0, 18);
    const airborne = entries.find(({event, flight}) => flight && event.date <= now && now < event.end);
    const weatherInput = weather && {...weather, now};

    // The source can test a persisted checksum without putting GLib in the model.
    const hidden = state => {
        if (!dismissed)
            return false;
        const key = glanceDismissKey(state);
        return key !== null && (typeof dismissed === 'function' ? dismissed(key, state.alert ? glanceDismissExpiry(state) : 0) :
            dismissed.has(key));
    };
    const add = (state, clock = 'replace', lock = 'replace') => {
        if (hidden(state))
            return false;
        candidates.push({...state, clock, lock});
        return true;
    };
    const active = (start, end) => {
        if (start >= end)
            return false;
        noteEdge?.(start);
        noteEdge?.(end);
        return start <= now && now < end;
    };
    const addFirst = (states, clock) => {
        states.some(state => add(state, clock, null));
    };

    const ordered = [...alerts].sort((a, b) => (a.begins > now) - (b.begins > now) || a.end - b.end);
    for (const alert of ordered) {
        const {seen, begins, end, level} = alert;
        if (!active(seen, end))
            continue;
        if (begins < end)
            noteEdge?.(begins);
        const future = begins > now;
        const state = {alert, future, now};
        if (level === 'danger')
            add({...state, kind: 'alert-danger', urgent: true});
        else if (level === 'notice')
            add({...state, kind: 'alert-notice'}, null, null);
        else {
            const recent = active(seen, Math.min(end, seen + SOON));
            const starting = begins > seen && active(begins, Math.min(end, begins + SOON));
            if (recent || starting)
                add({...state, kind: 'alert-new'}, 'replace', 'beside');
            else
                add({...state, kind: 'alert'}, 'beside', 'beside');
        }
    }

    addFirst(glanceTimers(clocks, now, active), 'replace');
    addFirst(glanceAlarms(clocks, now, active, noteEdge), null);
    addFirst(glancePhoneEvents(lowGlancePhone(phones), events, details, now, active)
        .filter(({event}) => !hidden({kind: 'event-soon', event})), 'replace');
    for (const {event, booking} of bookings) {
        if (!booking?.hotel)
            continue;
        if (!booking.allDay) {
            const start = +event.date;
            const day = localDay(event.date);
            firstCheckIns.set(day, Math.min(start, firstCheckIns.get(day) ?? Infinity));
            // Only the check-in time counts toward the end of a day's agenda.
            if (start < todayEnds)
                previewStart = Math.max(previewStart, start);
        }
        for (const stage of hotelStages(event)) {
            if (active(stage.start, stage.expiry))
                add({kind: stage.kind, expiry: stage.expiry, event, booking, place: details.get(event.id)?.place ?? ''},
                    'replace', 'beside');
        }
    }

    for (const entry of entries) {
        const {event, flight, booking, details: info} = entry;
        const start = +event.date, end = +event.end;
        const day = localDay(event.date);
        const first = !days.has(day) && start <= (firstCheckIns.get(day) ?? Infinity);
        days.add(day);
        if (start < todayEnds)
            previewStart = Math.max(previewStart, end);

        if (flight) {
            // Notes supply a local clock time. A matched pass supplies an absolute Date.
            const boarding = boardingTime(info?.boarding?.time, event.date);
            const boardingStart = boarding ? +boarding - BOARDING_SOON : start;
            const departureStart = start - FLIGHT_SOON;
            const flightState = {event, flight, boarding, gate: info?.boarding?.gate ?? '',
                seat: info?.boarding?.seat ?? '', group: info?.boarding?.group ?? ''};
            const canShow = !airborne || airborne === entry;
            if (active(day, Math.min(departureStart, boardingStart)) && canShow)
                add({kind: 'flight-today', ...flightState}, 'beside', 'beside');
            const boardsAt = start - 2 * HOUR;
            const departureEnd = Math.min(start, boardingStart);
            if (boarding && boardsAt < departureEnd)
                noteEdge?.(boardsAt);
            if (active(departureStart, departureEnd) && canShow)
                add({kind: 'flight-departs', ...flightState, showBoarding: !!boarding && now >= boardsAt});
            if (active(boardingStart, start)) {
                noteEdge?.(+boarding);
                if (canShow)
                    add({kind: 'boarding', ...flightState, minutes: Math.max(0, minutesUntil(boarding, now)),
                        boardingNow: now >= boarding, urgent: true});
            }
            if (active(start, end) && canShow)
                add({kind: 'flight-lands', ...flightState, minutes: minutesUntil(event.end, now)});
            continue;
        }

        const place = info?.place ?? '';
        const address = !!info?.address;
        const lead = first || address ? HOUR : info?.link && !place ? NOW : SOON;
        const minutes = minutesUntil(event.date, now);
        const eventState = {event, booking, place};
        if (info?.travel) {
            const {leaveBy} = info.travel;
            const close = +leaveBy - BOARDING_SOON;
            const travelState = {...eventState, travel: info.travel, minutes: minutesUntil(leaveBy, now)};
            if (active(+leaveBy - HOUR, Math.min(start, close)))
                add({kind: 'leave-ahead', ...travelState});
            if (active(close, start)) {
                noteEdge?.(+leaveBy);
                add({kind: 'leave', ...travelState, urgent: now >= leaveBy});
            }
        } else {
            if (info?.offer && active(start - TRAVEL_LEAD, start - lead) && !hidden({kind: 'event-soon', event}))
                add({kind: 'travel-offer', ...eventState, location: info.location, ask: info.offer === 'ask'}, null, null);
            if (active(start - lead, start - SOON))
                add({kind: 'event-ahead', ...eventState, address, minutes});
            if (active(start - Math.min(SOON, lead), start)) {
                const overlap = entries.some(other => other !== entry && other.event.date <= now && start < other.event.end);
                add({kind: 'event-soon', ...eventState, minutes, overlap});
            }
        }
        if (active(start, eventNowEnds(event)))
            add({kind: 'event-now', ...eventState});
        if (end - start >= SOON && active(end - NOW, end)) {
            const ending = {kind: 'event-ending', ...eventState, minutes: minutesUntil(event.end, now)};
            for (const other of entries) {
                if (other.event.date < end || other.event.date > end + NOW || other.flight && airborne)
                    continue;
                const boarding = other.flight && boardingTime(other.details?.boarding?.time, other.event.date);
                const nextFlightStage = !other.flight ? '' :
                    boarding && boarding - now <= BOARDING_SOON ? 'boarding' : 'flight-departs';
                const handoff = {...ending, next: other.event, nextBooking: other.booking,
                    nextFlightStage, nextPlace: other.details?.place ?? ''};
                if (!hidden(handoff)) {
                    add(handoff);
                    break;
                }
            }
            add(ending);
        }
        // The end can also unblock tomorrow, even after the event's visible windows.
        noteEdge?.(end);
    }

    const session = focusState(focus, now);
    if (session) {
        noteEdge?.(Math.ceil(session.endTime / 1000));
        add(session, null, null);
    }
    if (weatherInput) {
        const alert = glanceWeather(weatherInput);
        if (alert)
            add({kind: 'weather', weather: alert});
        if (noteEdge)
            noteEdge(nextGlanceWeatherEdge(weatherInput));
    }

    const tomorrow = entries.filter(({event}) => event.date >= todayEnds && event.date < dayAfterTomorrow);
    if (tomorrow.length) {
        if (active(previewStart, todayEnds)) {
            const visible = tomorrow.filter(({event, flight}) => !hidden({kind: 'tomorrow', event, flight}));
            if (visible.length) {
                const [{event, flight, booking, details: info}] = visible;
                const doneBy = visible.reduce((end, entry) => Math.max(end, +entry.event.end), +event.end);
                add({kind: 'tomorrow', event, flight, booking, place: info?.place ?? '', count: visible.length, doneBy: new Date(doneBy)},
                    event.date < localDay(now, 1, 8) ? 'replace' : null, 'beside');
            }
        }
    }
    if (entries.some(({event}) => event.date >= dayAfterTomorrow))
        noteEdge?.(todayEnds);
    // Before the user has answered, the offer is a question and gives way to everything else.
    const rank = state => state.ask ? RANK.size : RANK.get(state.kind);
    return candidates.sort((a, b) => rank(a) - rank(b));
}

export function glanceCandidates(input) {
    return rankedGlance(input);
}

export function glancePick(input, options = null) {
    const candidates = glanceCandidates(input);
    const primary = candidates[0] ?? null;
    const hasLine = (state, surface) => {
        if (!state[surface])
            return false;
        if (!options)
            return true;
        const text = glanceStateTexts(state, options);
        return !!(text[`${surface}Title`] || text[`${surface}Status`]);
    };
    const differentLine = (state, first) => {
        const event = glanceEvent(state);
        return state !== first && (!event || event.id !== glanceEvent(first)?.id);
    };
    const lock = candidates.find(state => hasLine(state, 'lock')) ?? null;
    return {
        primary,
        secondary: candidates.find(state => differentLine(state, primary)) ?? null,
        clock: candidates.find(state => hasLine(state, 'clock')) ?? null,
        lock,
        lockSecond: lock?.lock === 'replace' ? candidates.find(state =>
            differentLine(state, lock) && hasLine(state, 'lock')) ?? null : null,
    };
}

export function nextGlanceEdge(input) {
    let next = Infinity;
    rankedGlance(input, edge => {
        if (edge > input.now && +edge < next)
            next = +edge;
    });
    return Number.isFinite(next) ? new Date(next) : null;
}

function eventStateText(state, formatTime) {
    const {event, kind, minutes, next, nextPlace} = state;
    const shown = next ?? event;
    const booking = next ? state.nextBooking : state.booking;
    const title = glanceEventTitle(shown, booking);
    const icon = booking?.restaurant ? RESTAURANT_ICON : '';
    const start = formatTime(shown.date);
    const end = formatTime(shown.end);
    const range = `${start} – ${end}`;
    const detail = state.place ? `${state.place} · ${range}` : range;
    if (kind === 'travel-offer') {
        const status = state.place ? `At ${start} · ${state.place}` : `At ${start}`;
        return {title, calendarStatus: state.place ? `${start} · ${state.place}` : start, calendarStatusLead: start,
            widgetStatus: status, widgetStatusLead: `At ${start}`, headline: title, detail: status};
    }
    if (kind === 'event-ending') {
        if (next) {
            return {title, icon, status: `next at ${start}`, hidden: `at ${start}`, lockHidden: `Event at ${start}`,
                place: nextPlace, calendarStatus: `Next at ${start}`, widgetStatus: start,
                widgetAccessibleStatus: `Next at ${start}`,
                headline: `${title} · next at ${start}`, detail: nextPlace ? `${nextPlace} · ${range}` : range,
                secondaryDetail: `Next at ${start}`};
        }
        return {title, icon, status: `ends in ${minutes} min`, hidden: `in ${minutes} min`, lockHidden: `Event ends in ${minutes} min`,
            calendarStatus: `Ends in ${minutes} min · ${end}`, widgetStatus: `Ends in ${minutes} min`,
            headline: `${title} · ends in ${minutes} min`, detail};
    }
    if (state.overlap) {
        return {title, icon, status: `overlaps at ${start}`, hidden: `at ${start}`, lockHidden: `Event at ${start}`,
            calendarStatus: `Overlaps at ${start}`, widgetStatus: start, widgetAccessibleStatus: `Overlaps at ${start}`,
            headline: `${title} overlaps at ${start}`, detail};
    }
    return {title, icon, status: `at ${start}`, hidden: `at ${start}`, lockHidden: `Event at ${start}`,
        calendarStatus: `At ${start}`, widgetStatus: `At ${start}`, headline: `${title} at ${start}`, detail};
}

function leaveStateText(state, formatTime) {
    const title = glanceEventTitle(state.event, state.booking);
    const letters = [...title];
    // The minutes follow the title, so a long title is cut here instead of wrapping or pushing them out.
    const short = letters.length > SHORT_TITLE ? `${letters.slice(0, SHORT_TITLE - 1).join('').trimEnd()}…` : title;
    const time = formatTime(state.travel.leaveBy);
    const {minutes} = state;
    const status = state.urgent ? 'leave now' : state.kind === 'leave' ? `leave in ${minutes} min` : `leave by ${time}`;
    const headline = state.urgent ? 'Leave now' : state.kind === 'leave' ? `Leave in ${minutes} min` : `Leave by ${time}`;
    // Only the wrapping headlines keep the time on one line.
    const wrapped = headline.replace(time, time.replaceAll(' ', '\u00a0'));
    const mode = travelModeWords(state.travel.mode);
    const duration = state.travel.minutes;
    const detail = `${short} · about ${duration} min ${mode}`;
    return {title, status, hidden: status, lockHidden: headline, place: '', icon: LEAVE_ICON, hiddenIcon: LEAVE_ICON,
        calendarTitle: wrapped, calendarStatus: detail,
        calendarFullStatus: `${title} · about ${duration} min ${mode}`, widgetStatus: headline, headline: wrapped, detail};
}

function flightStateText(state, formatTime) {
    const {event, flight, boarding, gate, seat, group, kind, minutes} = state;
    const {city, number} = flight;
    const title = `Flight to ${city}`;
    const departure = formatTime(event.date);
    const clockHidden = `at ${departure}`;
    const lockHidden = `Event at ${departure}`;
    const icon = TAKEOFF_ICON;
    if (kind === 'boarding') {
        const where = gate ? `Gate ${gate}` : city;
        const label = state.boardingNow ? 'Boarding' : where;
        const status = state.boardingNow ? where : `boards in ${minutes} min`;
        const headline = state.boardingNow ? `Boarding · ${where}` : `${where} · boards in ${minutes} min`;
        const detail = seat && group ? `${number} · Seat ${seat} · Group ${group}`
            : seat ? `${number} · Seat ${seat}` : group ? `${number} · Group ${group}` : number;
        const seatLabel = seat ? `Seat ${seat}` : '';
        const boardingDetail = [gate ? `Gate ${gate}` : '', seatLabel].filter(Boolean).join(' · ');
        const departureDetail = `${seatLabel || number} · Departs ${departure}`;
        return {title: label, status, headline, detail, icon, hidden: clockHidden, lockHidden,
            lockStatus: `· ${status}`, widgetStatus: state.boardingNow ? where : `${minutes} min`,
            widgetAccessibleStatus: status, calendarTitle: state.boardingNow ? headline : `Boards in ${minutes} min`,
            calendarStatus: state.boardingNow ? departureDetail : boardingDetail || number,
            calendarFullTitle: headline, calendarFullStatus: departureDetail,
            secondaryDetail: status};
    }
    if (state.showBoarding) {
        const time = formatTime(boarding);
        const detail = gate ? `${number} · Boards ${time} · Gate ${gate}` : `${number} · Boards ${time}`;
        return {title, clockTitle: city, status: `boards ${time}`, hidden: clockHidden, lockHidden,
            headline: title, detail, icon, widgetStatus: time, widgetAccessibleStatus: `Boards ${time}`, calendarStatus: detail};
    }

    const detail = boarding ? `${number} · Departs ${departure}`
        : `${number} · Boards about ${formatTime(new Date(+event.date - 40 * MINUTE))}`;
    return {title, clockTitle: '', clockStatus: departure, status: `departs ${departure}`,
        icon, hidden: '', lockHidden: '', hiddenIcon: '', widgetStatus: departure,
        headline: `Flight to ${city} at ${departure}`, detail, calendarStatus: `${number} · Departs ${departure}`,
        widgetAccessibleStatus: `Departs ${departure}`};
}

function tomorrowStateText(state, formatTime) {
    const {event, flight, count, doneBy} = state;
    const title = flight ? `Flight to ${flight.city}` : glanceEventTitle(event, state.booking);
    const start = formatTime(event.date);
    const status = `tomorrow at ${start}`;
    const headline = `${title} tomorrow at ${start}`;
    const detail = count === 1 ? `${start} – ${formatTime(event.end)}`
        : `First of ${count} events · done by ${formatTime(doneBy)}`;
    return {title, status, clockStatus: `· ${start}`,
        hidden: `at ${start}`, lockHidden: `Event tomorrow at ${start}`,
        calendarTitle: headline, calendarStatus: detail, widgetStatus: start, widgetAccessibleStatus: `Tomorrow at ${start}`,
        headline, detail, secondaryTitle: headline, secondaryDetail: detail, secondaryFooterDetail: status,
        icon: flight ? TAKEOFF_ICON : state.booking?.restaurant ? RESTAURANT_ICON : ''};
}

function alertStateText({alert, future, now, clock}, formatHour) {
    const {event, hint, begins, end} = alert;
    const time = new Date(future ? begins : end);
    const hour = formatHour(time);
    const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][time.getDay()];
    const when = time - now > 12 * HOUR && localDay(time) !== localDay(now) ? `${weekday} ${hour}` : hour;
    const status = future ? `from ${when}` : `until ${when}`;
    const short = future ? `From ${when}` : `Until ${when}`;
    const detail = hint ? `${short} · ${hint}` : short;
    const icon = event === 'Tornado Warning' ? 'weather-tornado-symbolic' : 'weather-severe-alert-symbolic';
    return {title: event, status, icon, public: true, clockTitle: clock === 'beside' ? '' : event,
        clockStatus: clock === 'beside' ? status : `· ${status}`, calendarStatus: detail,
        widgetTitle: event.replace(/ Warning$/u, ''), widgetStatus: short, headline: event, detail, when};
}

const WEATHER = {
    drizzle: ['Drizzle', 'weather-drizzle-symbolic'],
    rain: ['Rain', 'weather-showers-symbolic'],
    heavy: ['Heavy rain', 'weather-showers-heavy-symbolic'],
    snow: ['Snow', 'weather-snow-symbolic'],
    storm: ['Storm', 'weather-storm-symbolic'],
    '': ['Dry', 'weather-clear-symbolic'],
};

function weatherStateText({wet, time, until, stronger}, formatHour) {
    const hour = formatHour(time);
    const [widgetTitle, icon] = WEATHER[wet];
    const title = wet ? `${widgetTitle} at ${hour}` : `Dry by ${hour}`;
    let detail = until ? `Until about ${formatHour(until)}` : '';
    if (stronger) {
        const strength = stronger.wet === 'heavy' ? 'Heavy' : WEATHER[stronger.wet][0];
        detail = `${strength} from about ${formatHour(stronger.time)}`;
    }
    return {title, status: '', hidden: '', lockHidden: '', calendarStatus: detail, widgetTitle,
        widgetStatus: wet ? `At ${hour}` : `By ${hour}`, secondaryDetail: detail, secondaryFooterDetail: '',
        headline: title, detail, icon, public: true};
}

function clockStateText(state, formatTime) {
    if (state.kind === 'timer') {
        const {minutes, deadline} = state;
        const headline = `Timer · ${minutes} min left`;
        const detail = `Ends at ${formatTime(new Date(deadline))}`;
        return {title: 'Timer', clockStatus: `· ${minutes} min`, icon: 'andromeda-clock-symbolic',
            calendarTitle: headline, calendarStatus: detail, widgetStatus: `${minutes} min left`,
            headline, detail, public: true};
    }
    const time = formatTime(new Date(state.ring));
    const headline = `Alarm at ${time}`;
    const detail = state.today ? 'Today' : `Tomorrow · ${state.repeat}`;
    return {title: 'Alarm', icon: 'alarm-symbolic', calendarTitle: headline, calendarStatus: detail,
        widgetStatus: `At ${time}`, headline, detail, public: true};
}

function phoneStateText({phone, event, minutes}, hideDetails) {
    const headline = `Phone at ${phone.level}%`;
    const detail = hideDetails ? `Event in ${minutes} min` : `${glanceEventTitle(event)} in ${minutes} min`;
    return {title: 'Phone', clockStatus: `at ${phone.level}%`, icon: 'phone-symbolic',
        calendarTitle: headline, calendarStatus: detail, widgetStatus: `At ${phone.level}%`,
        headline, detail, public: true};
}

function hotelStateText({kind, booking, event, place = ''}, formatTime) {
    const checkIn = kind === 'hotel-in';
    const {hotel, nights, allDay} = booking;
    const title = checkIn ? `Check in at ${hotel}` : `Check out of ${hotel}`;
    const headline = checkIn ? 'Check in' : 'Check out';
    const time = allDay ? '' : formatTime(checkIn ? event.date : event.end);
    const status = !time ? '' : checkIn ? `From ${time}` : `By ${time}`;
    const stay = nights === 1 ? '1 night' : `${nights} nights`;
    const detail = status ? `${status} · ${hotel}` : checkIn ? `${hotel} · ${stay}` : hotel;
    const calendarStatusLead = checkIn ? (status ? `${status} · ${stay}` : stay) : status;
    const calendarStatus = calendarStatusLead && place ? `${calendarStatusLead} · ${place}` : calendarStatusLead || place;
    return {title, clockTitle: checkIn ? `Check in · ${hotel}` : `Check out · ${hotel}`, status: '', place: '',
        lockStatus: status, hidden: time ? `at ${time}` : 'Event today', lockHidden: time ? `Event at ${time}` : 'Event today',
        calendarStatus, calendarStatusLead, calendarPlace: place, widgetTitle: headline, widgetStatus: status || hotel,
        widgetAccessibleStatus: status ? detail : hotel, headline, detail, secondaryDetail: status, icon: 'andromeda-hotel-symbolic'};
}

// Render a single candidate. The source can use the lock labels for a redacted second line.
export function glanceStateTexts(state, options = {}) {
    const {hideDetails, hideLockDetails = hideDetails, formatTime, formatHour = formatTime} = options;
    const kind = state?.kind;
    let text;
    if (state?.alert)
        text = alertStateText(state, formatHour);
    else if (kind === 'leave' || kind === 'leave-ahead')
        text = leaveStateText(state, formatTime);
    else if (kind === 'travel-offer' || kind === 'event-ahead' && !state.address || kind === 'event-ending' ||
        kind === 'event-soon' && state.overlap)
        text = eventStateText(state, formatTime);
    else if (state?.showBoarding || kind === 'flight-today' || kind === 'boarding')
        text = flightStateText(state, formatTime);
    else if (kind === 'tomorrow')
        text = tomorrowStateText(state, formatTime);
    else if (kind === 'weather')
        text = weatherStateText(state.weather, formatHour);
    else if (kind === 'timer' || kind === 'alarm')
        text = clockStateText(state, formatTime);
    else if (kind === 'phone-low')
        text = phoneStateText(state, hideDetails);
    else if (kind === 'hotel-in' || kind === 'hotel-out')
        text = hotelStateText(state, formatTime);

    if (!text) {
        const base = coreStateTexts(state, options);
        const icon = base.icon ?? '';
        return {
            clockTitle: base.clockTitle, clockPlace: state?.clock && !hideDetails ? state.place ?? '' : '',
            clockStatus: base.clockStatus, clockIcon: base.clockIcon,
            lockTitle: base.lockTitle, lockPlace: state?.lock && !hideLockDetails ? state.place ?? '' : '',
            lockStatus: base.lockStatus, lockIcon: base.lockIcon,
            calendarPlace: state?.place ?? '', calendarTitle: base.calendarTitle, calendarStatus: base.calendarStatus,
            calendarStatusLead: base.calendarStatusLead ?? '', calendarIcon: icon,
            widgetTitle: base.widgetTitle, widgetStatus: base.widgetStatus, widgetIcon: icon,
            widgetAccessibleStatus: base.widgetAccessibleStatus ?? base.widgetStatus,
            widgetHeadline: base.widgetHeadline, widgetDetail: base.widgetDetail,
            secondaryTitle: base.widgetTitle, secondaryDetail: base.widgetStatus, secondaryIcon: icon,
            secondaryFooterTitle: base.widgetTitle, secondaryFooterDetail: base.widgetStatus ? `· ${base.widgetStatus}` : '',
        };
    }

    const {title, status, icon = '', hiddenIcon = CALENDAR_ICON} = text;
    const place = text.place ?? state.place ?? '';
    const badgeIcon = icon || CALENDAR_ICON;
    const clockHidden = hideDetails && !text.public;
    const lockHidden = hideLockDetails && !text.public;
    const secondaryDetail = text.secondaryDetail ?? text.widgetStatus;
    return {
        clockTitle: state.clock && !clockHidden ? text.clockTitle ?? title : '',
        clockPlace: state.clock && !clockHidden ? place : '',
        clockStatus: state.clock ? clockHidden ? text.hidden : text.clockStatus ?? (status ? `· ${status}` : '') : '',
        clockIcon: state.clock ? clockHidden ? hiddenIcon : badgeIcon : '',
        lockTitle: state.lock && !lockHidden ? text.lockTitle ?? title : '',
        lockPlace: state.lock && !lockHidden ? place : '',
        lockStatus: state.lock ? lockHidden ? text.lockHidden : text.lockStatus ?? status : '',
        lockIcon: state.lock ? lockHidden ? hiddenIcon : badgeIcon : '',
        calendarPlace: text.calendarPlace ?? place, calendarTitle: text.calendarTitle ?? title, calendarStatus: text.calendarStatus,
        calendarStatusLead: text.calendarStatusLead ?? '', calendarFullTitle: text.calendarFullTitle, calendarFullStatus: text.calendarFullStatus,
        calendarIcon: icon, widgetTitle: text.widgetTitle ?? title, widgetStatus: text.widgetStatus, widgetIcon: icon,
        widgetStatusLead: text.widgetStatusLead,
        widgetAccessibleStatus: text.widgetAccessibleStatus ?? text.widgetStatus,
        widgetHeadline: text.headline, widgetDetail: text.detail,
        secondaryTitle: text.secondaryTitle ?? title, secondaryDetail, secondaryIcon: icon,
        secondaryFooterTitle: title, secondaryFooterDetail: text.secondaryFooterDetail ?? (secondaryDetail ? `· ${secondaryDetail}` : ''),
        when: text.when, urgent: !!state.urgent, danger: kind === 'alert-danger',
    };
}
