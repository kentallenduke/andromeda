import GLib from 'gi://GLib';
import {bookingInfo, glanceEventTitle, hotelStages} from '../lib/bookingEvent.js';

GLib.setenv('TZ', 'America/New_York', true);

let checks = 0;
function equal(actual, expected, message) {
    if (JSON.stringify(actual) !== JSON.stringify(expected))
        throw new Error(`${message}: ${JSON.stringify(actual)}`);
    checks++;
}

const date = (month, day, hour = 0) => new Date(2026, month, day, hour);
const stay = (summary, date, end) => ({summary, date, end});
const monthEnd = stay('Stay at Oak Lodge', date(11, 31), date(12, 2));
equal(bookingInfo(monthEnd), {hotel: 'Oak Lodge', nights: 2, allDay: true}, 'exclusive end across the year boundary');
equal(hotelStages(monthEnd), [
    {kind: 'hotel-in', start: +date(11, 31, 12), expiry: +date(11, 31, 21)},
    {kind: 'hotel-out', start: +date(12, 2, 6), expiry: +date(12, 2, 12)},
], 'stage edges use local dates');
for (const [month, day, hours] of [[2, 8, 23], [10, 1, 25]]) {
    const booking = stay('Stay at Oak Lodge', date(month, day), date(month, day + 2));
    equal((booking.end - booking.date) / 3_600_000, hours + 24, 'DST changes the duration');
    equal(bookingInfo(booking).nights, 2, 'DST does not change the number of nights');
    equal(hotelStages(booking)[1].start, +date(month, day + 2, 6), 'checkout starts at local 6 AM');
}
equal(bookingInfo(stay('STAY AT Oak Lodge ', date(11, 30, 15), date(12, 1, 10))),
    {hotel: 'Oak Lodge', nights: 2, allDay: false}, 'timed stay across a month end');
equal(bookingInfo(stay('Stay at home', date(11, 23), date(11, 24))), null, 'one-day all-day title is ordinary');
equal(bookingInfo(stay('Stay at home', date(11, 23, 10), date(11, 23, 12))), null, 'same-day timed title is ordinary');
for (const summary of ['Stay at ', 'Hotel Oak Lodge', 'Late stay at Oak Lodge', 'Séjour à Oak Lodge'])
    equal(bookingInfo({...monthEnd, summary}), null, 'near-miss title');
const table = stay('Reservation at The Oak', date(11, 23, 19), date(11, 23, 21));
equal(bookingInfo(table), {restaurant: 'The Oak'}, 'timed restaurant booking');
equal(glanceEventTitle(table), 'Table at The Oak', 'restaurant title');
equal(bookingInfo({...monthEnd, summary: table.summary}), null, 'all-day reservation is ordinary');
print(`booking-event-test: ${checks} checks passed`);
