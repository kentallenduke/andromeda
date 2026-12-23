import {isAllDay, timedEvent} from './calendarEvent.js';

const dayNumber = date => Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000;
const hourOn = (date, hour) => +new Date(date.getFullYear(), date.getMonth(), date.getDate(), hour);

export function bookingInfo(event) {
    const title = (event.summary ?? '').trim();
    const hotel = /^Stay at (.+)$/iu.exec(title);
    if (hotel) {
        const allDay = isAllDay(event);
        const nights = dayNumber(event.end) - dayNumber(event.date);
        // A single all-day calendar date is an ordinary event.
        return nights > (allDay ? 1 : 0) ? {hotel: hotel[1].trim(), nights, allDay} : null;
    }
    const table = /^Reservation at (.+)$/iu.exec(title);
    if (table && timedEvent(event) && event.end >= event.date)
        return {restaurant: table[1].trim()};
    return null;
}

export function hotelStages(event) {
    return [
        {kind: 'hotel-in', start: hourOn(event.date, 12), expiry: hourOn(event.date, 21)},
        {kind: 'hotel-out', start: hourOn(event.end, 6), expiry: hourOn(event.end, 12)},
    ];
}

export function glanceEventTitle(event, booking = bookingInfo(event)) {
    return booking?.restaurant ? `Table at ${booking.restaurant}` : event.summary || 'Event';
}
