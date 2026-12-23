import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {readTravelJson, TravelFetch} from '../lib/travelFetch.js';
import {addressFallbacks, addressSearchUrl, parseAddressReply, placeKey, shortMatchName} from '../lib/travelPlaces.js';
import {countRequest, dailyCount, distanceKm, drivingUrl, leaveBy, parseDrivingReply, parseTransitReply,
    requestEdge, requestFailure, transitUrl, travelMinutes, travelReplyText, walkingSeconds} from '../lib/travelTime.js';

GLib.setenv('TZ', 'America/New_York', true);
const minute = 60_000;
const hour = 60 * minute;
let checks = 0;
function equal(actual, expected, message) {
    if (JSON.stringify(actual) !== JSON.stringify(expected))
        throw new Error(`${message}. Expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    checks++;
}
function fixture(name) {
    const file = Gio.File.new_for_uri(import.meta.url).get_parent().resolve_relative_path(`fixtures/travel/${name}.json`);
    return JSON.parse(new TextDecoder().decode(file.load_contents(null)[1]));
}

const from = {lat: 37.77908, lon: -122.418372};
const to = {lat: 37.7934198, lon: -122.399472};
const start = new Date('2026-12-24T22:00:00Z');
const driving = fixture('osrm');
const transit = fixture('transit-v6');
const address = fixture('nominatim-address');
const named = fixture('nominatim-named');
const city = fixture('nominatim-city');
equal(travelReplyText({kind: 'no-start', match: 'Dentist, 214 Oak Street'}),
    'Dentist, 214 Oak Street saved. Set a starting address in Settings to see travel times', 'new match includes the starting-address instruction');
equal(travelReplyText({kind: 'no-start'}), 'Set a starting address in Settings to see travel times',
    'an already saved place shows only the starting-address instruction');
equal(placeKey('  TADICH  Grill\tSan Francisco  '), 'tadich grill san francisco', 'place keys normalize case and whitespace');
equal(addressFallbacks('Dentist, 214 Oak St, Suite 5, Springfield'), [
    'Dentist, 214 Oak St, Suite 5, Springfield', '214 Oak St, Suite 5, Springfield', '214 Oak St, Springfield',
], 'search whole address, then remove the name, then remove the suite');
equal(addressFallbacks('214 Oak St, Apartment 4, Room 1, Floor 5, Unit 2'), [
    '214 Oak St, Apartment 4, Room 1, Floor 5, Unit 2', '214 Oak St',
], 'unit identifiers never count as a later street');
equal(addressFallbacks('Dentist, 350 5th Ave, New York'), ['Dentist, 350 5th Ave, New York', '350 5th Ave, New York'],
    'a numbered street is found after the name');
equal(addressFallbacks('214 Oak St'), ['214 Oak St'], 'do not repeat equivalent queries');
equal(shortMatchName('One, Two, Three'), 'One, Two', 'match names use two comma parts');
equal(shortMatchName('Tadich Grill, 240, California Street, Financial District'), 'Tadich Grill, 240 California Street', 'a house number stays with its street');
equal(shortMatchName('Cafe, 41-12, 28th Avenue, Queens'), 'Cafe, 41-12 28th Avenue', 'a hyphenated house number stays with its street');
equal(shortMatchName('12b, Oak Lane, Springfield'), '12b Oak Lane, Springfield', 'a leading house number stays with its street');
equal(addressSearchUrl('214 Oak St, Springfield', 'en-US', from),
    'https://nominatim.openstreetmap.org/search?q=214%20Oak%20St%2C%20Springfield&format=jsonv2&limit=1&accept-language=en-US&viewbox=-125,40,-120,36',
    'address bias uses a whole-degree box without restricting results');
equal(addressSearchUrl('A & B', 'en', null),
    'https://nominatim.openstreetmap.org/search?q=A%20%26%20B&format=jsonv2&limit=1&accept-language=en', 'no bias without a start');
equal(drivingUrl(from, to), 'https://routing.openstreetmap.de/routed-car/route/v1/driving/-122.418,37.779;-122.399,37.793?overview=false',
    'OSRM receives rounded longitude first');
equal(transitUrl(from, to, start),
    'https://api.transitous.org/api/v6/plan?fromPlace=37.779,-122.418&toPlace=37.793,-122.399&time=2026-12-24T22%3A00%3A00.000Z&arriveBy=true&detailedLegs=false&maxTravelTime=120',
    'MOTIS receives rounded latitude first and an absolute arrival time');
equal(parseAddressReply(address, from), {name: 'Tadich Grill, 240 California Street', ...to}, 'real street-level reply');
equal(parseAddressReply(named, null).name, 'Tadich Grill, 240 California Street', 'named places use the same match rule');
equal(parseAddressReply(city, from), null, 'city-only matches are refused');
equal(parseAddressReply(fixture('nominatim-none'), from), null, 'empty search is a valid miss');
equal(parseAddressReply(address, {lat: 40, lon: -122}), null, 'match more than 150 km away is refused');
equal(parseAddressReply([{...address[0], lat: '91'}], null), null, 'out-of-range coordinates are refused');
for (const bad of [{}, [null], [{...address[0], lat: 37}], [{...address[0], display_name: 'x'.repeat(5000)}], [...address, ...address]])
    equal(parseAddressReply(bad, from), undefined, 'malformed address reply');

equal(parseDrivingReply(driving), 403.5, 'real OSRM reply uses duration in seconds');
equal(parseDrivingReply({code: 'NoRoute'}), null, 'OSRM can report a valid miss');
for (const duration of [59, 7201, Infinity])
    equal(parseDrivingReply({code: 'Ok', routes: [{duration}]}), null, 'implausible duration');
for (const bad of [{}, {code: 'Ok', routes: []}, {code: 'Ok', routes: [{duration: '404'}]}])
    equal(parseDrivingReply(bad), undefined, 'malformed OSRM reply');

const latest = parseTransitReply(transit, start);
equal(latest, {departure: Date.parse('2026-12-24T21:42:00Z'), seconds: 1080}, 'real MOTIS reply uses the latest departure arriving by start');
equal(parseTransitReply(transit, new Date(+start - 60_000)).departure, Date.parse('2026-12-24T21:36:00Z'),
    'an itinerary arriving after the event is skipped');
equal(parseTransitReply({itineraries: []}, start), null, 'no transit never becomes a car estimate');
for (const bad of [{}, {itineraries: [null]}, {itineraries: [{...transit.itineraries[0], duration: '1140'}]}])
    equal(parseTransitReply(bad, start), undefined, 'malformed MOTIS reply');
equal(parseTransitReply({itineraries: [{...transit.itineraries[0], duration: 10_000}]}, start), null,
    'overlong transit is rejected');

const toStream = data => Gio.MemoryInputStream.new_from_bytes(new GLib.Bytes(new TextEncoder().encode(data)));
for (const [file, parser] of [['nominatim-address', parseAddressReply], ['osrm', parseDrivingReply], ['transit-v6', parseTransitReply]]) {
    const body = JSON.stringify(fixture(file));
    const fill = 1024 * 1024 - new TextEncoder().encode(body).length;
    equal(parser(await readTravelJson(toStream(body.slice(0, -1)), null)), undefined, 'truncated JSON cannot reach a parser as a route');
    equal(parser(await readTravelJson(toStream(body + ' '.repeat(fill + 1)), null)), undefined, 'oversized JSON is refused before parsing');
    const reply = await readTravelJson(toStream(body + ' '.repeat(fill)), null);
    equal(reply, fixture(file), 'the inclusive 1 MB limit accepts a complete reply');
}
const fetcher = new TravelFetch(73);
for (const url of ['http://api.transitous.org/api/v6/plan', 'https://other.example/a', 'https://api.transitous.org:42/a',
    'https://user@api.transitous.org/a']) {
    const rejected = await fetcher.get(url, new Gio.Cancellable()).catch(error => error);
    equal(rejected.message, 'Travel request failed', 'disallowed URLs fail locally without exposing the URI');
}
fetcher.abort();

equal(Math.round(distanceKm(from, to) * 10), 23, 'straight-line distance from public landmarks');
equal(Math.round(distanceKm({lat: 0, lon: 179.99}, {lat: 0, lon: -179.99}) * 10), 22, 'distance crosses the antimeridian');
equal(walkingSeconds(1), 1040, 'walking allows for indirect streets');
equal(walkingSeconds(1.2), null, 'walking threshold is strict');
equal([travelMinutes(600, 'car'), travelMinutes(601, 'car'), travelMinutes(601, 'walk'), travelMinutes(601, 'transit')],
    [10, 15, 11, 11], 'only car durations above 10 minutes round in five-minute steps');
equal(leaveBy(start, 'car', 403.5), new Date('2026-12-24T21:45:00Z'), 'car includes five minutes and rounds down');
equal(leaveBy(start, 'car', 3600), new Date('2026-12-24T20:50:00Z'), 'a long drive includes 10 percent');
equal(leaveBy(start, 'walk', 1040), new Date('2026-12-24T21:35:00Z'), 'walking includes five minutes and rounds down');
equal(leaveBy(start, 'transit', latest.seconds, latest.departure), new Date('2026-12-24T21:40:00Z'),
    'transit uses the departure with a two-minute buffer');

let wait = null;
for (const delay of [15 * minute, hour, 6 * hour, 24 * hour, 24 * hour]) {
    wait = requestFailure(wait, 503, null, start);
    equal(wait.until - start, delay, 'backoff steps and cap');
}
equal(requestFailure(null, 429, '3600', start).until, +start + hour, 'Retry-After in seconds can extend backoff');
equal(requestFailure(null, 429, new Date(+start + hour).toUTCString(), start).until, +start + hour,
    'Retry-After HTTP date can extend backoff');
equal(requestEdge(null, wait, 'route', start, true), +start, 'a press skips backoff');
for (const status of [403, 410, 418, 451])
    equal(requestEdge(null, requestFailure(null, status, null, start), 'route', start, true),
        +start + 7 * 24 * hour, 'a press honors the seven-day refusal');

for (const [month, day, dayHours] of [[2, 8, 23], [10, 1, 25]]) {
    const midnight = new Date(2026, month, day);
    let counts = null;
    for (const [kind, max] of [['address', 6], ['route', 12]]) {
        for (let i = 0; i < max; i++) {
            equal(requestEdge(counts, null, kind, midnight, true), +midnight, 'each daily request before the limit is allowed');
            counts = countRequest(counts, kind, midnight);
        }
        counts = JSON.parse(JSON.stringify(counts));
        equal(requestEdge(counts, null, kind, midnight, true), +midnight + dayHours * hour,
            'a restart keeps the limit until the next local midnight across DST');
    }
    const yesterday = new Date(+midnight - 1);
    equal(dailyCount(counts, yesterday).address, 0, 'a future count does not block a clock set backward');
    equal(dailyCount(counts, new Date(+midnight + dayHours * hour)).route, 0, 'the next local day starts at zero');
}
print(`travel-time-test: ${checks} checks passed`);
