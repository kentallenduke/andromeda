import {timedEvent} from './widgets/upNextData.js';

const PREFIX = 'flight to ';

export function flightInfo(event) {
    const summary = event.summary?.trim();
    if (summary?.slice(0, PREFIX.length).toLowerCase() !== PREFIX)
        return null;
    const match = /^(.+) \(([A-Z0-9]{2}) ?([0-9]{1,4}[A-Z]?)\)$/.exec(summary.slice(PREFIX.length));
    if (!match || !/[A-Z]/.test(match[2]) || !timedEvent(event))
        return null;
    const [, destination, airline, code] = match;
    const city = destination.trim();
    return city ? {city, number: `${airline} ${code}`} : null;
}
