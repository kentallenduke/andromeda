import {bookingInfo} from './bookingEvent.js';
import {timedEvent} from './calendarEvent.js';
import {STREET_NUMBER} from './eventDetails.js';
import {flightInfo} from './flightEvent.js';
import {distanceKm, TRAVEL_LEAD, validCoordinates} from './travelTime.js';

const ADDRESS_DETAIL = /^(?:(?:suite|floor|room|unit|apartment)\b|apt\.?\s|#\s*\d)/iu;
const COORDINATE = /^[+-]?\d+(?:\.\d+)?$/u;

export const placeKey = location => location.trim().replace(/\s+/gu, ' ').toLowerCase();
export const travelEventKey = (event, location) => JSON.stringify([event.id, +event.date, location]);

export function travelEventEligible(event) {
    return timedEvent(event) && event.end >= event.date && !flightInfo(event) && !bookingInfo(event)?.hotel;
}

export function travelAddress(details) {
    return details?.address && !details.link ? details.location : '';
}

export function canOfferTravel(event, details, now, dismissed, offerDismissed) {
    return !dismissed && !offerDismissed && event.date > now && event.date - now <= TRAVEL_LEAD &&
        !!travelAddress(details) && travelEventEligible(event);
}

export function addressFallbacks(location) {
    const parts = location.split(',').map(part => part.trim()).filter(Boolean);
    const street = parts.slice(1).some(part => !ADDRESS_DETAIL.test(part) && STREET_NUMBER.test(part));
    const rest = street ? parts.slice(1) : parts;
    const searches = [location, rest.join(', '), rest.filter(part => !ADDRESS_DETAIL.test(part)).join(', ')];
    const unique = new Map();
    for (const text of searches) {
        const key = placeKey(text);
        if (key && !unique.has(key))
            unique.set(key, text);
    }
    return [...unique.values()];
}

export function addressSearchUrl(address, language, start) {
    const base = `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(address)}&format=jsonv2&limit=1&accept-language=${encodeURIComponent(language)}`;
    if (!start)
        return base;
    const lat = 150 / 111;
    const lon = lat / Math.cos(start.lat * Math.PI / 180);
    const west = Math.max(-180, Math.floor(start.lon - lon));
    const east = Math.min(180, Math.ceil(start.lon + lon));
    const north = Math.min(90, Math.ceil(start.lat + lat));
    const south = Math.max(-90, Math.floor(start.lat - lat));
    return `${base}&viewbox=${west},${north},${east},${south}`;
}

export function shortMatchName(name) {
    // The service writes "240, California Street"; keep the number with its street.
    return name.split(',').map(part => part.trim()).filter(Boolean).join(', ')
        .replace(/(^|, )(\d+(?:-\d+)?[a-z]?), /giu, '$1$2 ').split(', ').slice(0, 2).join(', ');
}

// undefined is an invalid reply, null is a valid search without a usable match.
export function parseAddressReply(json, start) {
    if (!Array.isArray(json) || json.length > 1)
        return undefined;
    if (!json.length)
        return null;
    const match = json[0];
    if (!Number.isInteger(match?.place_rank) || typeof match.lat !== 'string' ||
        typeof match.lon !== 'string' || !COORDINATE.test(match.lat) || !COORDINATE.test(match.lon) ||
        typeof match.display_name !== 'string' || match.display_name.length > 4096)
        return undefined;
    const place = {name: shortMatchName(match.display_name), lat: Number(match.lat), lon: Number(match.lon)};
    return match.place_rank >= 26 && place.name && validCoordinates(place) &&
        (!start || distanceKm(start, place) <= 150) ? place : null;
}
