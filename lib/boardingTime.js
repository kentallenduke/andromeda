const HOUR = 60 * 60_000;

export function boardingClock(value) {
    const match = /^(\d{1,2}):([0-5]\d)(?:\s*([ap]m))?$/iu.exec(value);
    if (!match)
        return null;
    const [, hours, minutes, period] = match;
    let hour = Number(hours);
    if (period) {
        if (hour < 1 || hour > 12)
            return null;
        hour = hour % 12 + (period.toLowerCase() === 'pm' ? 12 : 0);
    } else if (hour > 23) {
        return null;
    }
    return `${String(hour).padStart(2, '0')}:${minutes}`;
}

// A clock time belongs to the most recent occurrence at or before departure.
// A pass can supply an offset when its airport uses a different time zone.
export function boardingTime(value, departure, offset = null) {
    if (!Number.isFinite(+departure) || value === null || value === undefined)
        return null;
    let time = value;
    if (typeof value === 'string') {
        const clock = boardingClock(value);
        if (!clock)
            return null;
        const [hour, minute] = clock.split(':').map(Number);
        const day = new Date(+departure + (offset ?? 0));
        if (offset === null) {
            time = new Date(day.getFullYear(), day.getMonth(), day.getDate(), hour, minute);
            if (time > departure)
                time = new Date(day.getFullYear(), day.getMonth(), day.getDate() - 1, hour, minute);
            if (time.getHours() !== hour || time.getMinutes() !== minute)
                return null;
            // During a fall-back hour, the local clock can occur a second time.
            const later = new Date(+time + (day.getTimezoneOffset() - time.getTimezoneOffset()) * 60_000);
            if (later > time && later <= departure && later.getHours() === hour && later.getMinutes() === minute)
                time = later;
        } else {
            time = new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), hour, minute) - offset);
            if (time > departure)
                time = new Date(+time - 24 * HOUR);
        }
    }
    return time instanceof Date && time < departure && departure - time <= 6 * HOUR ? time : null;
}
