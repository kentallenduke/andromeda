const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
export const TRAVEL_LEAD = 3 * 60 * MINUTE;
export const PLACE_LIFETIME = 30 * DAY;
export const REQUEST_GAP = 2000;
const LIMIT = {address: 6, route: 12};
const WAITS = [15 * MINUTE, 60 * MINUTE, 360 * MINUTE, DAY];
const REFUSED = new Set([403, 410, 418, 451]);

export const validCoordinates = point => !!point &&
    Number.isFinite(point.lat) && Math.abs(point.lat) <= 90 &&
    Number.isFinite(point.lon) && Math.abs(point.lon) <= 180;

export function distanceKm(from, to) {
    const rad = Math.PI / 180;
    const a = Math.sin((to.lat - from.lat) * rad / 2) ** 2 +
        Math.cos(from.lat * rad) * Math.cos(to.lat * rad) * Math.sin((to.lon - from.lon) * rad / 2) ** 2;
    return 2 * 6371 * Math.asin(Math.sqrt(Math.min(1, a)));
}

export const plausibleSeconds = seconds => Number.isFinite(seconds) && seconds >= 60 && seconds <= 120 * 60;

export function walkingSeconds(km) {
    return km < 1.2 ? km * 1.3 / 4.5 * 3600 : null;
}

export const coordinate = value => value.toFixed(3);

export function drivingUrl(from, to) {
    const point = ({lat, lon}) => `${coordinate(lon)},${coordinate(lat)}`;
    return `https://routing.openstreetmap.de/routed-car/route/v1/driving/${point(from)};${point(to)}?overview=false`;
}

export function transitUrl(from, to, start) {
    const point = ({lat, lon}) => `${coordinate(lat)},${coordinate(lon)}`;
    return `https://api.transitous.org/api/v6/plan?fromPlace=${point(from)}&toPlace=${point(to)}&time=${encodeURIComponent(start.toISOString())}&arriveBy=true&detailedLegs=false&maxTravelTime=120`;
}

// undefined is malformed, null is a reply without a plausible route.
export function parseDrivingReply(json) {
    if (json?.code === 'NoRoute' || json?.code === 'NoSegment')
        return null;
    const seconds = json?.routes?.[0]?.duration;
    if (json?.code !== 'Ok' || !Array.isArray(json.routes) || typeof seconds !== 'number')
        return undefined;
    return plausibleSeconds(seconds) ? seconds : null;
}

function itineraryTime(value) {
    return typeof value === 'string' &&
        /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/u.test(value) ? Date.parse(value) : NaN;
}

export function parseTransitReply(json, start) {
    if (!Array.isArray(json?.itineraries))
        return undefined;
    let latest = null;
    for (const item of json.itineraries) {
        const departure = itineraryTime(item?.startTime);
        const arrival = itineraryTime(item?.endTime);
        if (!Number.isFinite(departure) || !Number.isFinite(arrival) || typeof item.duration !== 'number')
            return undefined;
        if (plausibleSeconds(item.duration) && plausibleSeconds((arrival - departure) / 1000) &&
            arrival <= start && (!latest || departure > latest.departure))
            latest = {departure, seconds: item.duration};
    }
    return latest;
}

export function travelMinutes(seconds, mode) {
    return mode === 'car' && seconds > 600 ? Math.ceil(seconds / 300) * 5 : Math.ceil(seconds / 60);
}

export function leaveBy(start, mode, seconds, departure) {
    if (mode === 'transit')
        return new Date(departure - 2 * MINUTE);
    const buffer = mode === 'car' ? Math.max(300, seconds * 0.1) : 300;
    return new Date(Math.floor((start - (seconds + buffer) * 1000) / (5 * MINUTE)) * 5 * MINUTE);
}

export function travelModeWords(mode) {
    return mode === 'car' ? 'by car' : mode === 'transit' ? 'by transit' : 'on foot';
}

export function travelReplyText({kind, match, minutes, mode}) {
    if (kind === 'estimate')
        return `${match} · about ${minutes} min ${travelModeWords(mode)}`;
    if (kind === 'saved')
        return `${match} saved`;
    if (kind === 'no-start') {
        return match ? `${match} saved. Set a starting address in Settings to see travel times`
            : `Set a starting address in Settings to see travel times`;
    }
    return {
        'no-address': "Couldn't find this address",
        'no-route': "Couldn't find a route",
        offline: "You're offline",
        unavailable: "Travel times aren't available right now",
    }[kind];
}

const localDate = now => `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`;
const nextDay = now => +new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);

export function dailyCount(state, now) {
    return state?.day === localDate(now) ? state : {day: localDate(now), address: 0, route: 0};
}

export function countRequest(state, kind, now) {
    const counts = dailyCount(state, now);
    return {...counts, [kind]: counts[kind] + 1};
}

export function requestEdge(counts, wait, kind, now, pressed) {
    return Math.max(+now, dailyCount(counts, now)[kind] >= LIMIT[kind] ? nextDay(now) : 0,
        wait?.offUntil ?? 0, pressed ? 0 : wait?.until ?? 0);
}

function retryEdge(value, now) {
    if (!value)
        return 0;
    const time = /^\d+$/u.test(value) ? +now + Number(value) * 1000 : Date.parse(value);
    return Number.isSafeInteger(time) ? time : 0;
}

export function requestFailure(previous, status, retryAfter, now) {
    const steps = Math.min((previous?.steps ?? 0) + 1, WAITS.length);
    return {steps, until: Math.max(+now + WAITS[steps - 1], retryEdge(retryAfter, now)),
        offUntil: REFUSED.has(status) ? +now + 7 * DAY : previous?.offUntil ?? 0};
}
