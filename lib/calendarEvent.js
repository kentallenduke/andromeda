// GNOME 51's CalendarEvent has no allDay flag: an EDS all-day event arrives as
// local midnight to a later local midnight.
const midnight = date => !date.getHours() && !date.getMinutes() && !date.getSeconds() && !date.getMilliseconds();
export function isAllDay(event) {
    return !!event && (event.allDay === true || event.end > event.date && midnight(event.date) && midnight(event.end));
}

export function timedEvent(event) {
    return !isAllDay(event) && event.end - event.date <= 86_400_000;
}
