import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {TravelService} from '../lib/travelService.js';
import {emptyTravelData, readTravelData, travelStore} from '../lib/travelStore.js';
import {canOfferTravel, placeKey} from '../lib/travelPlaces.js';
import {PLACE_LIFETIME} from '../lib/travelTime.js';

const minute = 60_000;
const base = +new Date(2026, 11, 23, 12);
const at = (minutes, ms = 0) => new Date(base + minutes * minute + ms);
const event = (id, minutes, extra = {}) => ({id, summary: id, date: at(minutes), end: at(minutes + 30), ...extra});
const dentist = event('dentist', 180);
const location = 'Dentist, 214 Oak St, Suite 5';
const key = placeKey(location);
const details = {address: true, place: 'Dentist', location, link: null};
const home = {lat: 37.77908, lon: -122.418372};
const found = {name: 'Dentist, 214 Oak Street', lat: 37.7934198, lon: -122.399472};
const address = [{display_name: 'Dentist, 214, Oak Street, San Francisco', lat: '37.7934198', lon: '-122.399472', place_rank: 30}];
const osrm = {code: 'Ok', routes: [{duration: 1200}]};
const flush = async () => {
    for (let turns = 0; turns < 30; turns++)
        await Promise.resolve();
};
let checks = 0;
function check(condition, message) {
    if (!condition)
        throw new Error(message);
    checks++;
}

function harness(data = emptyTravelData(), configured = {}, loading = Promise.resolve()) {
    let now = at(0), elapsed = 0, active = true, allowed = true, online = true, networkChanged;
    let entries = [], start = home, fixes = 0, aborted = 0, loads = 0, saves = 0, saved = JSON.stringify(data);
    const requests = [];
    const options = {mode: 'car', startType: 'location', start: null, cleared: 0, ...configured};
    const service = new TravelService({
        fetch: {
            get: (url, cancel) => new Promise(resolve => requests.push({url, cancel, resolve, at: +now})),
            abort: () => aborted++,
        },
        store: {load: () => { loads++; return loading.then(() => readTravelData(saved)); },
            save: async value => { saves++; saved = JSON.stringify(value); return true; }},
        options: () => options,
        now: () => now,
        elapsed: () => elapsed,
        locate: async () => { fixes++; return start; },
        allowed: () => allowed,
        network: {
            get_network_available: () => online,
            connect: (_name, callback) => { networkChanged = callback; return 1; },
            disconnect: () => { networkChanged = null; },
        },
    });
    const sync = () => {
        service.setActive(active);
        service.setEvents(entries);
    };
    service.changed = sync;
    return {
        service, requests, options,
        get state() { return readTravelData(saved); },
        get now() { return now; },
        get fixes() { return fixes; },
        get aborted() { return aborted; },
        get loads() { return loads; },
        get saves() { return saves; },
        setStart: value => { start = value; },
        setActive: value => { active = value; sync(); },
        setAllowed: value => { allowed = value; sync(); },
        setOnline: value => { online = value; networkChanged(); },
        send(events) { entries = events; sync(); },
        advance(date, gap = date - now) { elapsed += Math.max(0, gap); now = date; sync(); },
        answer(json, status = 200, retryAfter = null) { requests.at(-1).resolve({status, retryAfter, json}); },
        show: (item = dentist, info = details) => service.travel(item, info, now),
    };
}
const entry = (item = dentist, info = details, extra = {}) => ({event: item, details: info, ...extra});
const seeded = () => {
    const data = emptyTravelData();
    data.places[key] = found;
    return data;
};

check(!canOfferTravel(dentist, details, at(0, -1), false, false) &&
    canOfferTravel(dentist, details, at(0), false, false) &&
    canOfferTravel(dentist, details, at(180, -1), false, false) &&
    !canOfferTravel(dentist, details, at(180), false, false), 'travel offers start exactly three hours out and stop at the event start');
for (const [item, info, dismissed, offerDismissed] of [
    [event('all day', 180, {allDay: true}), details],
    [event('flight', 180, {summary: 'Flight to Denver (UA 1234)'}), details],
    [event('hotel', 180, {summary: 'Stay at Oak Lodge', end: at(180 + 1440)}), details],
    [dentist, {...details, link: 'https://meet.google.com/abc-defg-hij'}],
    [dentist, {...details, address: false}],
    [dentist, {...details, location: ''}],
    [dentist, details, true],
    [dentist, details, false, true],
]) {
    check(!canOfferTravel(item, info, at(0), dismissed, offerDismissed), 'excluded events cannot offer travel, even before consent');
}

let finishLoading;
const loadingStore = new Promise(resolve => { finishLoading = resolve; });
const consent = harness(seeded(), {cleared: 7, startType: 'address'}, loadingStore);
consent.setActive(false);
await flush();
check(!consent.loads && !consent.saves && !consent.fixes && !consent.requests.length,
    'an inactive service does not touch saved travel data, even with a recorded clear');
consent.setActive(true);
consent.send([entry(dentist, null, {pending: true})]);
const consentPress = consent.service.press(dentist, location);
check(consent.service.busy(dentist) && consent.loads === 1, 'the first press queues during initial load and calendar refresh');
finishLoading();
await flush();
check(!consent.requests.length && !consent.fixes, 'loading the saved file does not release a press with unconfirmed details');
consent.send([entry({...dentist})]);
await flush();
check(consent.requests.length === 1 && consent.requests[0].url.includes('nominatim'), 'confirmed details release the queued press');
consent.answer(address);
check((await consentPress).kind === 'no-start', 'the original press gets the reply after both waits');
consent.service.destroy();

const waitingOnCalendar = harness();
waitingOnCalendar.send([entry(dentist, details, {pending: true})]);
const pendingPress = waitingOnCalendar.service.press(dentist, location);
check(waitingOnCalendar.show()?.offer && waitingOnCalendar.service.busy(dentist),
    'a queued press leaves the button visible and busy while the cache and calendar settle');
await flush();
waitingOnCalendar.setActive(false);
waitingOnCalendar.setActive(true);
waitingOnCalendar.send([entry()]);
check((await pendingPress).kind === 'cancelled' && !waitingOnCalendar.requests.length && !waitingOnCalendar.fixes,
    'switching off cancels a pending press even when the cache has already loaded');
waitingOnCalendar.service.destroy();

let failLoad;
const loadFailed = harness(emptyTravelData(), {}, new Promise((_resolve, reject) => { failLoad = reject; }));
loadFailed.send([entry()]);
const failedLoadPress = loadFailed.service.press(dentist, location);
failLoad(new Error('Travel store is unreadable'));
check((await failedLoadPress).kind === 'unavailable' && !loadFailed.requests.length && !loadFailed.fixes,
    'an unreadable cache resolves the queued press without attempting any request');
loadFailed.service.destroy();

for (const interruption of ['lock', 'switch off', 'destroy', 'changed address', 'event removed']) {
    let finish;
    const loading = new Promise(resolve => { finish = resolve; });
    const waiting = harness(emptyTravelData(), {}, loading);
    waiting.send([entry()]);
    let reply;
    const press = waiting.service.press(dentist, location).then(value => { reply = value; });
    if (interruption === 'lock' || interruption === 'switch off') {
        if (interruption === 'lock')
            waiting.setAllowed(false);
        waiting.setActive(false);
    } else if (interruption === 'destroy') {
        waiting.service.destroy();
    } else {
        waiting.send(interruption === 'event removed' ? [] : [entry(dentist, {...details, location: '80 Other Street'})]);
    }
    await flush();
    check(reply?.kind === 'cancelled', `${interruption} cancels the queued press before the store finishes`);
    finish();
    await press;
    await flush();
    check(!waiting.requests.length && !waiting.fixes, `${interruption} leaves no work to resume after loading`);
    if (interruption !== 'destroy')
        waiting.service.destroy();
}

let h = harness();
h.advance(at(-1));
h.send([entry()]);
await flush();
check(h.show() === null && h.service.nextEdge(h.now) === +at(0), 'the initial moment is an edge three hours ahead');
h.advance(at(0));
await flush();
check(h.show().offer && !h.requests.length && !h.fixes, 'unsaved places only show an offer');
const pressed = h.service.press(dentist);
await flush();
check(h.requests.length === 1 && h.requests[0].url.includes('Dentist%2C%20214') && h.service.busy(dentist),
    'the press starts one address search and keeps the offer busy');
h.answer([]);
await flush();
check(h.requests.length === 1 && h.service.nextEdge(h.now) === +at(0, 2000), 'the fallback uses a one-shot spacing edge');
h.advance(at(0, 1999));
await flush();
check(h.requests.length === 1, 'the fallback waits the full gap');
h.advance(at(0, 2000));
await flush();
check(h.requests.length === 2 && h.requests[1].url.includes('q=214%20Oak%20St%2C%20Suite%205'), 'try the street without the name');
h.answer([]);
await flush();
h.advance(at(0, 4000));
await flush();
check(h.requests.length === 3 && h.requests[2].url.includes('q=214%20Oak%20St&'), 'try the street without the suite');
h.answer(address);
await flush();
check(h.state.places[key].name === found.name && h.requests.length === 3, 'the match is saved before the route');
h.advance(at(0, 6000));
await flush();
check(h.requests.length === 4 && h.requests[3].url.startsWith('https://routing.openstreetmap.de/'),
    'the press proceeds to driving when the queue opens');
h.answer(osrm);
await flush();
const estimate = await pressed;
check(estimate.kind === 'estimate' && estimate.minutes === 20 && estimate.match === found.name &&
    h.show().mode === 'car' && h.state.counts.address === 3 && h.state.counts.route === 1, 'press publishes and caches a car estimate');
check(h.service.undo(estimate.undo) && h.show().offer && !h.state.places[key] && !Object.keys(h.state.cars).length &&
    h.state.counts.route === 1, 'Undo forgets the place and its durations and keeps the daily count');
h.advance(at(0, 8000));
const repeated = h.service.press(dentist);
await flush();
h.answer(address);
await flush();
h.advance(at(0, 10_000));
await flush();
h.answer(osrm);
await flush();
check(h.service.undo((await repeated).undo), 'the same place can be found again after Undo');
h.advance(at(0, 12_000));
const third = h.service.press(dentist);
await flush();
h.answer(address);
await flush();
h.advance(at(0, 14_000));
await flush();
check((await third).kind === 'saved' && h.requests.length === 7 && h.state.counts.route === 2,
    'Undo and a fresh press cannot spend a third route on the same event');
h.service.destroy();

h = harness(seeded());
h.send([entry()]);
await flush();
h.answer(null, 503, '1200');
await flush();
check(!h.show() && h.service.nextEdge(h.now) === +at(20), 'a failed first route schedules its Retry-After edge');
h.advance(at(19));
await flush();
check(h.requests.length === 1 && h.fixes === 1, 'the retry waits out the full backoff');
h.advance(at(20));
await flush();
check(h.requests.length === 2 && h.fixes === 2, 'one retry uses the second route');
h.answer(osrm);
await flush();
check(h.show()?.mode === 'car' && h.service.nextEdge(h.now) === Infinity, 'the successful retry leaves no refresh');
h.advance(at(100));
await flush();
check(h.requests.length === 2 && h.fixes === 2, 'no third route is scheduled');
h.service.destroy();

h = harness(seeded());
h.setStart(null);
h.send([entry()]);
await flush();
for (const [time, fixes] of [[0, 1], [30, 2], [60, 3], [90, 4], [120, 5], [150, 6]]) {
    h.advance(at(time));
    await flush();
    check(h.fixes === fixes && !h.requests.length && h.service.nextEdge(h.now) === (time === 150 ? Infinity : +at(time + 30)),
        'a missing start retries every 30 minutes only before the event');
}
h.advance(at(180));
await flush();
check(h.fixes === 6, 'the event start ends location checks');
h.service.destroy();

h = harness(seeded());
h.setStart(null);
h.send([entry()]);
await flush();
h.setStart(home);
h.advance(at(30));
await flush();
check(h.requests.length === 1 && h.fixes === 2, 'a usable location on the next check starts the first route');
h.answer(osrm);
await flush();
check(h.show()?.mode === 'car', 'the first valid route replaces the ordinary card');
h.service.destroy();

h = harness();
h.send([entry()]);
await flush();
const failed = h.service.press(dentist);
await flush();
h.answer(address);
await flush();
h.advance(at(0, 2000));
await flush();
h.answer(null, 503);
await flush();
const saved = await failed;
check(saved.kind === 'saved' && saved.match === found.name && h.service.nextEdge(h.now) === +at(15, 2000),
    'a press that saves a place before the first route fails offers Undo and schedules a retry');
check(h.service.undo(saved.undo) && h.show().offer, 'Undo forgets the saved place and cancels its retry');
h.advance(at(15, 2000));
await flush();
check(h.requests.length === 2 && !h.state.places[key], 'no retry runs after Undo');
h.service.destroy();

const never = harness(seeded());
never.setActive(false);
never.send([entry()]);
await flush();
check(!never.requests.length && !never.fixes, 'off prevents all work');
never.setOnline(false);
never.setActive(true);
await flush();
check(!never.requests.length && !never.fixes, 'offline prevents all work');
never.setAllowed(false);
never.setOnline(true);
await flush();
check(!never.requests.length && !never.fixes, 'the live lock gate also prevents all work');
never.setAllowed(true);
never.send([
    entry(event('all day', 180, {allDay: true})),
    entry(event('flight', 180, {summary: 'Flight to Denver (UA 1234)'})),
    entry(event('hotel', 180, {summary: 'Stay at Oak Lodge', end: at(180 + 1440)})),
    entry(event('remote', 180), {...details, link: 'https://meet.google.com/abc-defg-hij'}),
    entry(dentist, details, {dismissed: true}),
]);
await flush();
check(!never.requests.length && !never.fixes, 'excluded events never obtain a start or send a request');
never.send([entry()]);
await flush();
check(never.requests.length === 1, 'unlock and eligibility resume the first route');
never.setActive(false);
never.answer(osrm);
await flush();
check(never.aborted === 1 && never.requests[0].cancel.is_cancelled() && !never.show() &&
    !Object.keys(never.state.cars).length, 'turning off aborts Soup and drops a late route');
never.service.destroy();

h = harness(seeded(), {mode: 'transit'});
h.send([entry()]);
await flush();
check(h.requests.length === 1 && h.requests[0].url.includes('api.transitous.org'), 'saved places start with one transit request');
h.send([entry({...dentist}, null, {pending: true})]);
const arrive = +dentist.date;
const itinerary = departure => ({startTime: new Date(departure).toISOString(),
    endTime: new Date(departure + 20 * minute).toISOString(), duration: 1200});
h.answer({itineraries: [itinerary(arrive - 30 * minute)]});
await flush();
check(!h.show() && !h.requests[0].cancel.is_cancelled(), 'a reload pauses publication while details are unknown');
const reloaded = {...dentist};
h.send([entry(reloaded)]);
await flush();
const transit = h.show(reloaded);
check(transit?.mode === 'transit' && +transit.leaveBy === arrive - 32 * minute &&
    h.requests.length === 1 && !Object.keys(h.state.cars).length, 'the same id, start and location retain the in-memory route');
const refresh = new Date(+transit.leaveBy - 60 * minute);
check(h.service.nextEdge(h.now) === +refresh, 'the second moment is one hour before leave-by');
h.advance(new Date(+refresh - 1));
await flush();
check(h.fixes === 1, 'no location check before the second edge');
h.setStart({lat: home.lat - 0.03, lon: home.lon});
h.advance(refresh);
await flush();
check(h.requests.length === 2 && h.fixes === 2, 'movement over a kilometer triggers one refresh');
h.answer({itineraries: [itinerary(arrive - 45 * minute)]});
await flush();
h.advance(at(169));
await flush();
check(h.requests.length === 2, 'even an updated leave-by cannot schedule a third route');
h.service.destroy();

h = harness(seeded(), {mode: 'transit'});
h.send([entry()]);
await flush();
h.answer({itineraries: [itinerary(arrive - 30 * minute)]});
await flush();
h.advance(refresh);
await flush();
check(h.fixes === 2 && h.requests.length === 1 && h.show()?.mode === 'transit',
    'a move of less than a kilometer keeps the first route');
h.advance(at(179));
await flush();
check(h.fixes === 2, 'a small move consumes the second moment');
h.service.destroy();

h = harness(seeded());
h.send([entry()]);
await flush();
h.send([entry({...dentist}, {...details, location: '80 Other Street'})]);
h.answer(osrm);
await flush();
check(h.requests[0].cancel.is_cancelled() && !Object.keys(h.state.cars).length &&
    h.show(dentist, {...details, location: '80 Other Street'}).offer, 'a changed location cancels the old continuation');
h.service.destroy();

h = harness(seeded(), {startType: 'address', start: {lat: found.lat - 0.006, lon: found.lon}, mode: 'transit'});
h.send([entry()]);
await flush();
check(h.show().mode === 'walk' && !h.requests.length && !h.fixes, 'a nearby fixed address walks without GeoClue or a route request');
check(h.service.nextEdge(h.now) === Infinity, 'a fixed address never schedules a moving-start refresh');
h.service.destroy();

h = harness(seeded(), {startType: 'address', start: home});
h.send([entry(), entry(event('another dentist', 181))]);
await flush();
h.answer(osrm);
await flush();
h.advance(at(1));
await flush();
check(h.requests.length === 1 && h.show(event('another dentist', 181))?.mode === 'car' && !h.fixes,
    'the next event at the same place and start shares the saved car duration');
const old = h.state;
h.service.destroy();
h = harness(old, {startType: 'address', start: home});
h.send([entry()]);
await flush();
check(h.show().mode === 'car' && !h.requests.length, 'the saved car duration also survives a restart');
h.options.cleared = 99;
h.setActive(true);
await flush();
check(h.show().offer && !h.state.places[key] && !Object.keys(h.state.cars).length &&
    h.state.counts.route === 1, 'clear saved places keeps the provider counters');
h.service.destroy();

h = harness();
h.setStart(null);
h.send([entry()]);
await flush();
h.setOnline(false);
check((await h.service.press(dentist)).kind === 'offline', 'an offline press returns a distinct reply');
h.setOnline(true);
const save = h.service.press(dentist);
await flush();
check(!h.requests[0].url.includes('viewbox'), 'an unusable fix omits the bias');
h.answer(address);
await flush();
const noStart = await save;
check(noStart.kind === 'no-start' && noStart.match === found.name && noStart.undo &&
    h.state.places[key] && !h.state.misses[key] && h.requests.length === 1,
    'a successful address search with no location saves the place and replies with the match and Undo');
const savedNoStart = await h.service.press(dentist);
check(savedNoStart.kind === 'no-start' && !savedNoStart.match && !savedNoStart.undo && h.requests.length === 1,
    'a press at an already saved place has no new match or Undo');
h.service.destroy();

const single = {...details, location: '214 Oak St'};
h = harness(emptyTravelData(), {startType: 'address'});
h.send([entry()]);
await flush();
const saveForUndo = h.service.press(dentist);
await flush();
h.answer(address);
const {undo} = await saveForUndo;
h.advance(at(0, 2000));
const searchDuringUndo = h.service.searchStartingAddress(single.location, new Gio.Cancellable());
await flush();
check(h.requests.length === 2 && h.requests[1].url.includes('q=214%20Oak%20St&'), 'the starting-address search is running');
check(!h.service.undo({}) && h.state.places[key], 'a different token leaves the saved place available to Undo');
check(h.service.undo(undo) && !h.state.places[key] && !h.service.undo(undo) && !h.requests[1].cancel.is_cancelled(),
    'Undo removes the place once and leaves the unrelated search running');
h.answer(address);
check((await searchDuringUndo).kind === 'match', 'the starting-address search can still publish its match');
h.service.destroy();

for (const interruption of ['lock', 'switch off', 'destroy']) {
    let loaded;
    const loading = new Promise(resolve => { loaded = resolve; });
    h = harness(emptyTravelData(), {startType: 'address'}, loading);
    h.send([]);
    let reply;
    const cancel = new Gio.Cancellable();
    const search = h.service.searchStartingAddress(single.location, cancel).then(value => { reply = value; });
    if (interruption === 'lock')
        h.setAllowed(false);
    if (interruption === 'destroy')
        h.service.destroy();
    else
        h.setActive(false);
    await flush();
    check(reply?.kind === 'cancelled' && cancel.is_cancelled(), `${interruption} cancels a search before the store finishes loading`);
    if (interruption !== 'destroy') {
        h.setAllowed(true);
        h.setActive(true);
    }
    loaded();
    await search;
    await flush();
    check(!h.requests.length && !h.state.counts, `${interruption} prevents the cancelled search from sending after load`);
    if (interruption !== 'destroy')
        h.service.destroy();
}

h = harness(emptyTravelData(), {startType: 'address'});
h.send([entry(dentist, single)]);
const startSearch = h.service.searchStartingAddress(single.location, new Gio.Cancellable());
await flush();
check(h.requests.length === 1 && h.requests[0].url.includes('q=214%20Oak%20St&') && !h.fixes,
    'Settings sends one address search without using current location');
h.answer(address);
await flush();
const startMatch = await startSearch;
check(startMatch.kind === 'match' && startMatch.place.name === found.name && !Object.keys(h.state.places).length &&
    h.state.counts.address === 1, 'Settings receives the match and shares the saved address quota');
const eventSearch = h.service.press(dentist);
await flush();
check(h.requests.length === 1, 'calendar presses respect the gap after a Settings search');
h.advance(at(0, 2000));
await flush();
h.answer([]);
await flush();
check((await eventSearch).kind === 'no-address' && h.state.counts.address === 2, 'both address searches count against the same quota');
h.advance(at(0, 4000));
const cancelStart = new Gio.Cancellable();
const lateStart = h.service.searchStartingAddress(single.location, cancelStart);
await flush();
h.service.cancelStartingAddress(cancelStart);
h.answer(address);
await flush();
check((await lateStart).kind === 'cancelled' && h.requests.at(-1).cancel.is_cancelled() && h.aborted === 1,
    'closing Settings aborts its request and drops a late match');
h.setAllowed(false);
check((await h.service.searchStartingAddress(single.location, new Gio.Cancellable())).kind === 'unavailable' && h.requests.length === 3,
    'Settings address searches also respect the lock gate');
h.service.destroy();

h = harness(seeded());
h.setActive(false);
h.options.cleared = 101;
check(await h.service.saveClearedPlaces() && !h.state.places[key] && h.state.cleared === 101 && !h.requests.length,
    'clearing places updates the saved file and generation even while travel is off');
h.service.destroy();

h = harness();
h.send([entry(dentist, single)]);
await flush();
const miss = h.service.press(dentist);
await flush();
h.answer([]);
await flush();
check((await miss).kind === 'no-address' && !h.show(dentist, single) &&
    h.state.misses[placeKey(single.location)] === +h.now + PLACE_LIFETIME, 'a failure to match brings back Map for 30 days');
h.service.destroy();

h = harness();
h.send([entry(dentist, single)]);
await flush();
const banned = h.service.press(dentist);
await flush();
h.answer(null, 403);
await flush();
check((await banned).kind === 'unavailable' && h.state.waits.address.offUntil === +h.now + 7 * 24 * 60 * minute,
    'an operator refusal turns off the service for seven days');
check((await h.service.press(dentist)).kind === 'unavailable' && h.requests.length === 1,
    'press cannot override the turn-off');
h.service.destroy();

h = harness();
h.send([entry()]);
await flush();
const lockedSearch = h.service.press(dentist);
await flush();
h.setActive(false);
h.answer(address);
await flush();
check((await lockedSearch).kind === 'cancelled' && h.aborted === 1 && !h.state.places[key] && h.requests.length === 1,
    'locking during a search aborts it before a place or a route can be published');
h.setActive(true);
await flush();
check(h.show().offer && h.requests.length === 1, 'unlock does not auto-search a previously unsaved place');
h.service.destroy();

const limited = seeded();
limited.counts = {day: `${dentist.date.getFullYear()}-${dentist.date.getMonth() + 1}-${dentist.date.getDate()}`, address: 6, route: 12};
h = harness(limited);
h.send([entry(), entry(event('other address', 180), single)]);
await flush();
check(!h.requests.length && (await h.service.press(event('other address', 180))).kind === 'unavailable',
    'persisted daily limits apply to automatic routes and presses');
h.advance(at(-1440));
h.send([entry(event('previous day event', -1260))]);
await flush();
check(h.requests.length === 1 && h.state.counts.route === 1, 'a clock rollback starts a count for its local date');
h.answer(osrm);
await flush();
h.service.destroy();

const dirname = GLib.dir_make_tmp('andromeda-travel-test-XXXXXX');
const filename = `${dirname}/travel.json`;
const store = travelStore(filename);
const file = Gio.File.new_for_path(filename);
try {
    check((await store.load()).version === 1, 'a missing file starts with empty data');
    const data = emptyTravelData();
    data.places.__proto__ = found;
    data.places.constructor = found;
    await store.save(data);
    let loaded = await travelStore(filename).load();
    check(Object.getPrototypeOf(loaded.places) === null && Object.hasOwn(loaded.places, '__proto__') &&
        Object.hasOwn(loaded.places, 'constructor'), 'odd keys round trip as owned place entries');
    check((file.query_info('unix::mode', Gio.FileQueryInfoFlags.NONE, null).get_attribute_uint32('unix::mode') & 0o777) === 0o600,
        'travel data is private');
    file.set_attribute_uint32('unix::mode', 0o644, Gio.FileQueryInfoFlags.NONE, null);
    await store.save({...data, version: 2});
    check((file.query_info('unix::mode', Gio.FileQueryInfoFlags.NONE, null).get_attribute_uint32('unix::mode') & 0o777) === 0o600,
        'replacement makes an existing file private');
    check(await store.load() === null, 'a future file is left untouched');
    file.replace_contents(new TextEncoder().encode('{partial'), null, false, Gio.FileCreateFlags.NONE, null);
    loaded = await store.load();
    check(loaded.version === 1 && !Object.keys(loaded.places).length, 'corrupt data loads as empty');
} finally {
    if (file.query_exists(null))
        file.delete(null);
    Gio.File.new_for_path(dirname).delete(null);
}

print(`travel-service-test: ${checks} checks passed`);
