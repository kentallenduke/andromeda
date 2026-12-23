import {timedEvent} from './calendarEvent.js';

export const PHONE_EVENT_LEAD = 120 * 60_000;

export function lowGlancePhone(phones) {
    let lowest = null;
    for (const phone of phones) {
        const battery = phone.battery;
        if (!phone.paired || !phone.connected || phone.type === 'tablet' ||
            !battery || battery.charging || !Number.isInteger(battery.level) || battery.level < 0 || battery.level > 20)
            continue;
        if (!lowest || battery.level < lowest.level)
            lowest = {id: phone.id, level: battery.level};
    }
    return lowest;
}

export function glancePhoneEvents(phone, events, details, now, active) {
    if (!phone)
        return [];
    const candidates = [];
    for (const event of events) {
        if (!timedEvent(event) || event.end < event.date || !details.get(event.id)?.address)
            continue;
        const start = +event.date;
        if (active(start - PHONE_EVENT_LEAD, start))
            candidates.push({kind: 'phone-low', phone, event, minutes: Math.ceil((start - now) / 60_000)});
    }
    return candidates.sort((a, b) => a.event.date - b.event.date);
}
