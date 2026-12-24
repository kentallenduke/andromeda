import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {lookupEventDetails} from '../lib/glanceMeeting.js';
import {createGlanceSourceRegistry, GlanceSource} from '../lib/glanceSource.js';
import {glanceFooterEvent} from '../lib/glance.js';

let checks = 0;
function check(condition, message) {
    if (!condition)
        throw new Error(message);
    checks++;
}

const meet = 'https://meet.google.com/abc-defg-hij';
const zoom = 'https://zoom.us/j/123';
const series = 'book\nseries\n';
const rid = '20261210T150000Z';
const instance = series + rid;
const deferred = () => {
    let resolve, reject;
    const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
    return {promise, resolve, reject};
};

// Cover the actual GJS callbacks and finish results without a session bus.
const reads = [];
const sourceRecord = {};
const objects = new Map([[null, meet], [rid, zoom]]);
const missing = {matches: (domain, code) => domain === 4 && code === 1};
const failed = {matches: () => false};
const client = {
    get_object(uid, recurrenceId, cancel, callback) {
        reads.push([uid, recurrenceId, cancel]);
        callback(this, recurrenceId);
    },
    get_object_finish(recurrenceId) {
        if (!objects.has(recurrenceId))
            throw missing;
        const value = objects.get(recurrenceId);
        if (value === failed)
            throw failed;
        return [true, {as_ical_string: () => `BEGIN:VEVENT\r\nLOCATION:214 Oak St\r\nDESCRIPTION:Boarding 17:35 Gate B12\r\nURL:${value}\r\nEND:VEVENT`}];
    },
};
const ECal = {
    ClientSourceType: {EVENTS: 0},
    ClientError: {OBJECT_NOT_FOUND: 1},
    Client: {
        connect(source, type, _wait, _cancellable, callback) {
            check(source === sourceRecord && type === 0, 'connect to the event calendar for the matching source UID');
            callback(null, client);
        },
        connect_finish: result => result,
        error_quark: () => 4,
    },
};
const backend = {
    load: async () => [{default: {}}, {default: ECal}],
    registry: async () => ({ref_source: uid => uid === 'book' ? sourceRecord : null}),
};
const cancel = new Gio.Cancellable();
check((await lookupEventDetails(instance, cancel, backend)).link === zoom && reads.length === 1 &&
    reads[0][0] === 'series' && reads[0][1] === rid && reads[0][2] === cancel, 'look up a recurring instance first');
objects.delete(rid);
check((await lookupEventDetails(instance, cancel, backend)).link === meet && reads.length === 3 &&
    reads[1][1] === rid && reads[2][1] === null, 'a missing instance falls back to the master');
check((await lookupEventDetails(series, cancel, backend)).link === meet && reads.length === 4 && reads[3][1] === null,
    'a nonrecurring ID asks for the master directly');
objects.set(rid, '');
const thisInstance = await lookupEventDetails(instance, cancel, backend);
check(!thisInstance.link && thisInstance.address && thisInstance.place === '214 Oak St' &&
    thisInstance.boarding.gate === 'B12' && reads.length === 5,
    'an existing exception with no meeting link stands on its own');
check(await lookupEventDetails('missing\nseries\n', cancel, backend) === null && reads.length === 5,
    'a missing source never connects');
check(await lookupEventDetails('invalid fixture ID', cancel, backend) === null, 'a malformed stock ID never connects');
check(await lookupEventDetails(`${series}\n`, cancel, backend) === null && reads.length === 5,
    'an extra separator cannot make the lookup read a different event');
objects.set(rid, failed);
check(await lookupEventDetails(instance, cancel, backend).catch(error => error) === failed && reads.length === 6,
    'an unrelated lookup error never falls back');
const registry = deferred();
const interrupted = lookupEventDetails(instance, cancel, {...backend, registry: () => registry.promise});
await Promise.resolve();
cancel.cancel();
registry.resolve({ref_source: () => sourceRecord});
check(await interrupted === null && reads.length === 6, 'canceling during registry creation never starts a calendar lookup');

// Drive the real source with fake Shell signals and controlled asynchronous replies.
class Signals {
    constructor(settings = {}) { this.settings = settings; this.signals = new Map(); }
    connectObject(...args) { this.signals.set(args.pop(), args); }
    disconnectObject(owner) { this.signals.delete(owner); }
    emit(name) {
        for (const args of [...this.signals.values()]) {
            for (let i = 0; i < args.length; i += 2) {
                if (args[i] === name)
                    args[i + 1]();
            }
        }
    }

    get_boolean(key) { return this.settings[key] ?? false; }
    get_string(key) { return this.settings[key] ?? ''; }
    get_int(key) { return this.settings[key] ?? 0; }
    get_int64(key) { return this.get_int(key); }
    get_strv(key) { return this.settings[key] ?? []; }
    set_boolean(key, value) {
        if (this.get_boolean(key) !== value) {
            this.settings[key] = value;
            this.emit(`changed::${key}`);
        }
        return true;
    }
    set_strv(key, value) { this.settings[key] = value; this.emit(`changed::${key}`); return true; }
}

const start = +new Date(2026, 11, 23, 12);
const minute = 60_000;
const at = offset => new Date(start + offset * minute);
const event = (id, begin, end, summary = id) => ({id, date: at(begin), end: at(end), summary});
const review = event(instance, 15, 75, 'Review');
const other = event('other', 24, 60, 'Other');
const far = event('far', 80, 100, 'Later');
const flight = event('flight', 360, 450, 'Flight to Denver (UA 1234)');
const nextDay = event('nextDay', 800, 900, 'Flight to Denver (UA 1234)');
const wallClock = new Signals();
const sessionMode = Object.assign(new Signals(), {isGreeter: false, isLocked: false});
const settings = new Signals();
const notifications = new Signals({'show-in-lock-screen': true});
const clockSettings = new Signals({'clock-format': '12h'});
const weather = Object.assign(new Signals(), {available: true, hasLocation: true, info: null});
const appMonitor = new Signals();
const requests = [];
const watches = [];
let passApp = false;
let update, released = 0;
let now = at(0);
const source = new GlanceSource(settings, {
    now: () => now, wallClock, sessionMode, weather, notifications, clockSettings, appMonitor,
    loadEvents: async () => (_owner, callback) => {
        update = callback;
        return () => released++;
    },
    lookup(id, cancellable) {
        const reply = deferred();
        requests.push({id, cancellable, ...reply});
        return reply.promise;
    },
    watchPasses(flights, changed) {
        const watch = {flights, changed, stopped: false};
        watches.push(watch);
        return () => { watch.stopped = true; };
    },
    passApp: () => passApp,
});
const flush = async () => { await Promise.resolve(); await Promise.resolve(); };
const send = (time, events, extra = {}) => {
    now = time;
    update({now, events, available: true, loading: false, pending: false, ...extra});
};
const request = id => requests.findLast(item => item.id === id);
const tick = time => {
    now = time;
    wallClock.emit('notify::clock');
};
let changes = 0;
source.connect('changed', () => changes++);
await flush();

send(at(0), [review, other, far, nextDay]);
check(source.current.state.event === review && source.current.secondary.event === other &&
    !source.current.action && requests.length === 3 && !watches.length,
'read the winner, runner-up and an event inside 90 minutes without watching tomorrow’s Downloads');
check(request(far.id) !== undefined, 'preload within 90 minutes');
const priorChanges = changes;
request(far.id).resolve({link: zoom, address: false, place: '', boarding: null});
await flush();
check(changes === priorChanges, 'an off-screen lookup does not emit a visible change');
request(review.id).resolve({link: meet, address: true, place: '214 Oak St', boarding: null});
await flush();
check(source.current.action.label === 'Join' && source.current.action.target === meet &&
    source.current.calendarStatus === 'In 15 min · 214 Oak St', 'Join wins over Map and place reaches the visible text');
tick(at(1));
check(source.current.calendarStatus.startsWith('In 14 min') && requests.length === 3,
    'the Shell minute changes text and retains the same event-object lookups');

const replacement = {...review, summary: 'Updated review'};
send(at(1), [replacement, other, far]);
check(!source.current.action && requests.length === 4, 'a new event object invalidates its old details');
const staleOther = request(other.id);
send(at(1), [replacement, far]);
check(staleOther.cancellable.is_cancelled(), 'removing an event cancels its request');
staleOther.resolve({link: meet});
await flush();
check(!source.current.action, 'a stale removed event cannot publish its link');
request(review.id).resolve({link: null, address: true, place: '214 Oak St', location: '214 Oak St, Springfield', boarding: null});
await flush();
check(source.current.action.label === 'Map' && source.current.action.target === '214 Oak St, Springfield' &&
    source.current.action.name === '214 Oak St', 'Map uses the full address and names the short place');

const symbol = (name, offset) => ({
    get_value_conditions: () => [false, 0, 0],
    is_valid: () => true, is_daytime: () => true, get_icon_name: () => name, get_value_update: () => [true, +at(offset) / 1000],
});
weather.info = {...symbol('weather-clear', 0), get_forecast_list: () => [
    symbol('weather-clear', 0), symbol('weather-clear', 60), symbol('weather-showers-scattered', 120),
    symbol('weather-showers', 180), symbol('weather-clear', 240),
]};
weather.emit('changed');
check(source.current.secondaryTitle === 'Rain at 1 PM' && source.current.lockBelow.text === 'Rain at 1 PM',
    'the shared client signals a forecast without an update request');
clockSettings.settings['clock-format'] = '24h';
clockSettings.emit('changed::clock-format');
check(source.current.secondaryTitle === 'Rain at 13:00', '24-hour weather keeps the minutes on the hour');
clockSettings.settings['clock-format'] = '12h';
clockSettings.emit('changed::clock-format');
const token = source.dismiss(source.current.state);
const expiresAt = (value, end) => /^[0-9a-f]{64}:\d+$/u.test(value) && value.endsWith(`:${+end / 1000}`);
check(expiresAt(token, review.end) && settings.get_strv('glance-dismissed')[0] === token &&
    source.current.state.kind === 'weather' && source.isEventDismissed(review), 'dismissal stores a checksum and the event end');
source.undo(token);
check(source.current.state.event === replacement && !settings.get_strv('glance-dismissed').length, 'Undo restores the event');
const weatherToken = source.dismiss(source.current.secondary);
check(expiresAt(weatherToken, at(180)) && !source.current.secondary, 'a forecast dismissal lasts until the spell ends');
weather.info.get_forecast_list = () => [
    symbol('weather-clear', 0), symbol('weather-clear', 60), symbol('weather-clear', 120),
    symbol('weather-showers', 180), symbol('weather-clear', 240),
];
weather.emit('changed');
check(!source.current.secondary && settings.get_strv('glance-dismissed').includes(weatherToken),
    'a rain forecast that moves from 1 PM to 2 PM stays dismissed');
tick(at(61));
check(settings.get_strv('glance-dismissed').includes(weatherToken), 'the original start does not expire the spell');
weather.info = null;
weather.emit('changed');
tick(at(180));
check(!settings.get_strv('glance-dismissed').length, 'a forecast dismissal expires during a forecast outage');
weather.info = {...symbol('weather-clear', 180), get_forecast_list: () => [
    symbol('weather-clear', 180), symbol('weather-clear', 240), symbol('weather-showers', 300),
    symbol('weather-clear', 360),
]};
weather.emit('changed');
check(source.current.calendarTitle === 'Rain at 4 PM', 'the next rain spell shows after the earlier expiry');
weather.info = null;

send(at(1), [replacement, other]);
const inFlight = request(other.id);
sessionMode.isLocked = true;
sessionMode.emit('updated');
check(inFlight.cancellable.is_cancelled() && released === 1 && !source.current.action &&
    source.current.lockLine.place === '214 Oak St', 'lock cancels lookups, retains known place, and hides all actions');
inFlight.resolve({link: zoom});
await flush();
check(!source.current.action && requests.at(-1) === inFlight, 'a late reply while locked is ignored');
sessionMode.isLocked = false;
sessionMode.emit('updated');
check(request(other.id) !== inFlight, 'unlock can restart an interrupted lookup');
const dismiss = source.dismiss(source.current.state);
check(!!dismiss, 'ordinary event can be dismissed after unlocking');
send(at(1), [], {pending: true});
check(settings.get_strv('glance-dismissed').includes(dismiss), 'an incomplete calendar snapshot preserves dismissals');
send(at(1), []);
check(source.current.state === null &&
    glanceFooterEvent([replacement], source.current, at(1), event => source.isEventDismissed(event)) === null &&
    settings.get_strv('glance-dismissed').includes(dismiss),
'a remapped footer sees the cleared snapshot and a completed empty calendar preserves dismissal');
send(at(1), [replacement]);
check(source.isEventDismissed(replacement) && !source.current.state, 'the dismissed event stays hidden when the month reloads');
const malformed = ['ignored', `${'a'.repeat(64)}:bad`, dismiss.split(':')[0]];
settings.set_strv('glance-dismissed', [...malformed, dismiss]);
sessionMode.isLocked = true;
sessionMode.emit('updated');
source.undo(dismiss);
check(settings.get_strv('glance-dismissed').includes(dismiss) &&
    source.dismiss({kind: 'event-soon', event: other}) === null, 'a locked session rejects Dismiss and Undo writes');
tick(at(75));
check(!source.isEventDismissed(replacement) && settings.get_strv('glance-dismissed').includes(dismiss),
    'the locked source ignores expired entries and leaves storage alone');
sessionMode.isLocked = false;
sessionMode.emit('updated');
check(JSON.stringify(settings.get_strv('glance-dismissed')) === JSON.stringify(malformed),
    'unlock prunes expired entries and ignores malformed or legacy tokens');
settings.set_strv('glance-dismissed', []);

const running = event('running', -40, 8, 'Running');
const following = event('following', 16, 65, 'Following');
send(at(0), [running, following]);
request(following.id).resolve({link: meet});
await flush();
check(source.current.calendarTitle === 'Following' && source.current.secondaryTitle === 'Running' &&
    source.current.lockBelow.text === 'Running ends in 8 min', 'a handoff renders two distinct meetings');
const handoffToken = source.dismiss(source.current.state);
check(expiresAt(handoffToken, following.end) && !source.isEventDismissed(running) &&
    source.isEventDismissed(following) && source.current.widgetStatus === 'Ends in 8 min',
'handoff dismissal hides the displayed next meeting and brings back the running one');
source.undo(handoffToken);
check(source.current.calendarTitle === 'Following' && !source.isEventDismissed(following),
    'Undo restores the next meeting on the handoff');

weather.info = null;
send(at(0), [flight]);
check(watches.length === 1 && source.current.state.kind === 'flight-today' &&
    source.current.clockLine.mode === 'beside' && source.current.lockBelow.text === 'Flight to Denver departs 6:00 PM',
'a same-day flight starts one pass watch and leaves weather beside its departure');
settings.settings['glance-hide-details'] = true;
settings.emit('changed::glance-hide-details');
check(!source.current.clockLine.text && !source.current.lockBelow.text, 'hidden details clear both flight-day badges');
settings.settings['glance-hide-details'] = false;
settings.emit('changed::glance-hide-details');

const flightToken = source.dismiss(source.current.state);
tick(at(180));
check(!!flightToken && source.current.state.kind === 'flight-departs' && watches.length === 1,
    'the 3-hour edge restores a dismissed flight without reopening Downloads');
const departureChanges = changes;
tick(at(181));
check(changes === departureChanges, 'a fixed departure time does not emit on minute ticks');
const notes = request(flight.id);
notes.resolve({place: '', address: false, link: zoom, boarding: {time: '17:00', gate: 'A1'}});
await flush();
tick(at(260));
check(source.current.clockLine.status === '· boards 5:00 PM' && !source.current.action,
    'boarding notes supply a time and never show Join for a flight');
const pass = {file: Gio.File.new_for_path('/tmp/glance-fixture.pkpass'), boarding: {time: at(340), gate: 'B12', seat: '14C'}};
watches[0].changed(new Map([[flight.id, pass]]));
check(source.current.clockLine.status === '· boards 5:40 PM' && !source.current.action, 'the pass wins over calendar notes');
passApp = true;
appMonitor.emit('changed');
check(source.current.action.label === 'Pass', 'Pass appears when a handler is installed');
tick(at(325));
check(source.current.state.kind === 'boarding' && source.current.clockLine.urgent && !source.current.clockLine.danger,
    'the pass starts the urgent boarding state');
sessionMode.isLocked = true;
sessionMode.emit('updated');
check(watches[0].stopped && !source.current.action && source.current.lockLine.urgent, 'lock releases Downloads but keeps known boarding');
watches[0].changed(new Map());
check(source.current.lockLine.urgent, 'an obsolete Downloads reply cannot wipe the known pass');
sessionMode.isLocked = false;
sessionMode.emit('updated');
check(watches.length === 2, 'an active flight watch restarts at unlock');
tick(at(360));
check(watches[1].stopped && !source.current.action && source.current.state.kind === 'flight-lands',
    'departure releases Downloads and the Pass button');
send(at(719), [nextDay]);
check(watches.length === 2 && source.current.state.kind === 'flight-departs',
    'a departure that is already in view before midnight still does not start Downloads');
check(source._timeout > 0, 'the midnight pass edge has a one-shot timer');
tick(at(720));
check(watches.length === 3 && watches[2].flights[0].id === nextDay.id, 'the local midnight starts a new day’s pass watch');
const finalChanges = changes;
let destroyed = false;
source.connect('destroy', () => { destroyed = true; });
source.destroy();
check(watches[2].stopped && !source._timeout && released === 4 && !wallClock.signals.size && !sessionMode.signals.size &&
    !weather.signals.size && !settings.signals.size && !appMonitor.signals.size,
'the source disconnects all inputs and releases the one-shot');
check(destroyed, 'the last source release lets UI-only consumers remove the Undo snackbar');
check(changes === finalChanges, 'cleanup publishes no new states');

const localSettings = new Signals();
const localSession = Object.assign(new Signals(), {isLocked: false, isGreeter: false});
const localClock = new Signals();
const phones = [{id: 'phone', type: 'phone', paired: true, connected: true, battery: {level: 15}}];
const timer = deadline => ({kind: 'clock-timer', config: {state: {deadline: +deadline}}});
const alarm = {kind: 'clock-alarm', config: {alarm: {enabled: true, hour: 7, minute: 0, repeat: 'daily'}}};
const reservation = event('dinner', 110, 180, 'Reservation at The Oak');
const addressDetails = {address: true, place: '214 Oak St', location: '214 Oak St, Springfield', link: meet};
const lookups = [];
let publishEvents;
const registrySources = [];
const localRegistry = createGlanceSourceRegistry((settings, inputs) => {
    const shared = new GlanceSource(settings, {...inputs, now: () => now, wallClock: localClock, sessionMode: localSession,
        notifications, clockSettings, loadEvents: async () => (_owner, callback) => {
            publishEvents = callback;
            return () => { publishEvents = null; };
        }, lookup: async id => { lookups.push(id); return addressDetails; }});
    registrySources.push(shared);
    return shared;
});
const publish = (time, events) => {
    now = time;
    publishEvents({events, now, available: true, loading: false, pending: false});
};

now = at(0);
localRegistry.setClocks([timer(at(4))]);
localRegistry.setPhones(phones);
check(!registrySources.length, 'producers can publish without starting a source');
const firstUse = localRegistry.retain(localSettings);
const shared = firstUse.source;
const again = localRegistry.retain(localSettings);
check(shared === again.source && shared.current.state.kind === 'timer', 'first consumers receive the prior timer snapshot');
again.release();
await flush();
publish(at(0), [reservation]);
await flush();
check(shared.current.secondary.kind === 'phone-low' && lookups.includes(reservation.id) &&
    shared.current.secondaryDetail === 'At 15%', 'the early phone window resolves addresses beyond 90 minutes');
let localChanges = 0;
shared.connect('changed', () => localChanges++);
localRegistry.setClocks([{...timer(at(4)), config: {state: {...timer(at(4)).config.state, duration: 300_000}}}]);
check(localChanges === 0, 'saving a timer with the same visible text emits no change');
localRegistry.setClocks([{...timer(at(4)), config: {state: {deadline: null, paused: true}}}]);
check(shared.current.state.kind === 'phone-low' && !shared.current.action, 'pausing hands over without an event action on the phone card');
const phoneToken = shared.dismiss(shared.current.state);
check(phoneToken.endsWith(`:${+reservation.date / 1000}`) && !shared.current.state &&
    !shared.isEventDismissed(reservation), 'dismissing the phone warning preserves the calendar event');
shared.undo(phoneToken);
check(shared.current.state.kind === 'phone-low', 'Undo restores the phone warning');
localRegistry.setClocks([timer(at(4))]);
localRegistry.setClocks([timer(at(5))]);
check(shared.current.calendarTitle === 'Timer · 5 min left', 'start and plus one minute publish new timer text');
const timerToken = shared.dismiss(shared.current.state);
localRegistry.setClocks([]);
check(localSettings.get_strv('glance-dismissed').includes(timerToken), 'removing a timer does not prune its dismissal');
localSession.isLocked = true;
localSession.emit('updated');
now = at(5);
localClock.emit('notify::clock');
check(localSettings.get_strv('glance-dismissed').includes(timerToken) && !shared.current.lockLine.text &&
    !shared.dismiss(shared.current.state), 'lock hides the phone line and cannot write dismissals');
shared.undo(timerToken);
check(localSettings.get_strv('glance-dismissed').includes(timerToken), 'Undo cannot write while locked');
localSession.isLocked = false;
localSession.emit('updated');
check(!localSettings.get_strv('glance-dismissed').includes(timerToken), 'unlock prunes expired deadlines');
firstUse.release();
check(!publishEvents && !localClock.signals.size, 'the last consumer releases the source while producers remain');

const secondUse = localRegistry.retain(localSettings);
const renewed = secondUse.source;
await flush();
publish(at(5), [reservation]);
await flush();
check(renewed !== shared && renewed.current.state.kind === 'phone-low', 'recreated source receives retained producer snapshots');
localRegistry.setPhones([]);
check(!renewed.current.state, 'Phone Link off clears what the source sees');
publish(at(360), []);
localRegistry.setClocks([alarm]);
const alarmToken = renewed.dismiss(renewed.current.state);
check(alarmToken.endsWith(`:${+at(1140) / 1000}`) && !renewed.current.state, 'alarm dismisses until its next ring');
renewed.undo(alarmToken);
check(renewed.current.state.kind === 'alarm' && !renewed.current.action, 'Undo restores the alarm');
localRegistry.setClocks([]);
check(!renewed.current.state, 'desktop widgets off clears the alarm');
publish(at(60), [reservation]);
await flush();
check(renewed.current.action?.label === 'Map' && renewed.current.action.target === addressDetails.location,
    'restaurant bookings with addresses open Map');
const stay = event('hotel', 180, 720, 'Stay at Oak Lodge');
publish(at(1080), [stay]);
await flush();
check(renewed.current.state.kind === 'hotel-out' && renewed.current.action?.label === 'Map',
    'an active checkout can resolve an address after the scheduled event has ended');
const hotelToken = renewed.dismiss(renewed.current.state);
check(hotelToken.endsWith(`:${+at(1440) / 1000}`) && renewed.isEventDismissed(stay), 'checkout dismisses through noon');
renewed.undo(hotelToken);
check(renewed.current.state.kind === 'hotel-out', 'Undo restores checkout');
publish(at(0), [reservation]);
localRegistry.setPhones(phones);
localRegistry.setClocks([timer(at(5))]);
await flush();
check(renewed.current.state.kind === 'timer' && renewed.current.secondary.kind === 'phone-low',
    'both producers can also publish after a consumer starts');
secondUse.release();

const travelSettings = new Signals();
const travelSession = Object.assign(new Signals(), {isLocked: false, isGreeter: false});
const travelClock = new Signals();
const tripEvent = event('dentist', 180, 220, 'Dentist');
const tripDetails = {address: true, place: 'Dentist', location: 'Dentist, 214 Oak St, Springfield', link: null};
let calendarUpdate, snapshots, route, pressedEvent, pressedLocation, undone, stopped;
let travelLookups = 0, travelCalls = 0, travelActive = false, busy = false, edge = Infinity;
const travel = {
    changed: null,
    setActive(active) { travelActive = active; },
    setEvents(events) { travelCalls++; snapshots = events; },
    travel: (_event, _details, time) => { travelCalls++; return route && time >= edge ? route : {offer: true}; },
    nextEdge: () => { travelCalls++; return edge; },
    busy: () => { travelCalls++; return busy; },
    press: async (item, location) => { travelCalls++; pressedEvent = item; pressedLocation = location; return {kind: 'saved'}; },
    undo: token => { undone = token; return true; },
    destroy: () => { stopped = true; },
};
now = at(-1);
const tripSource = new GlanceSource(travelSettings, {
    now: () => now, sessionMode: travelSession, wallClock: travelClock, weather: null, notifications, clockSettings,
    loadEvents: async () => (_owner, callback) => {
        calendarUpdate = callback;
        callback({events: [tripEvent], available: true, loading: false, pending: false, now});
        return () => { calendarUpdate = null; };
    },
    lookup: async () => { travelLookups++; return tripDetails; },
    travel,
});
await flush();
check(!travelLookups && !travelActive && !tripSource.current.action, 'an unasked offer waits for the three-hour edge');
now = at(0);
tripSource.tick();
await flush();
const target = tripSource.current.action?.target;
check(travelLookups === 1 && tripSource.current.state.kind === 'travel-offer' && tripSource.current.action.name === 'Dentist' &&
    tripSource.current.action.label === 'Travel time' && !tripSource.current.action.busy &&
    !tripSource.current.clockLine.text && !tripSource.current.lockLine.text && !travelActive && !travelCalls,
    'the unasked offer uses only local details and publishes a named button with no clock or lock line');
check((await tripSource.pressTravel(target)).kind === 'cancelled' && !travelCalls, 'an unconsented press cannot reach the service');
const localOfferToken = tripSource.dismiss(tripSource.current.state);
check(expiresAt(localOfferToken, tripEvent.date) && !tripSource.current.state && !tripSource.isEventDismissed(tripEvent),
    'dismissing a local offer leaves the ordinary event alone');
tripSource.undo(localOfferToken);
travelSession.isLocked = true;
travelSession.emit('updated');
check(!tripSource.current.action && !tripSource.answerTravelConsent(true) &&
    !travelSettings.get_boolean('glance-travel-asked') && !travelCalls, 'locking cancels consent without an answer');
travelSession.isLocked = false;
travelSession.emit('updated');
await flush();
check(tripSource.current.action?.target === target, 'unlock restores an unanswered offer');
now = at(130);
tripSource.tick();
check(tripSource.current.action?.label === 'Travel time' && tripSource.answerTravelConsent(false) &&
    tripSource.current.action?.label === 'Map' && travelSettings.get_boolean('glance-travel-asked') &&
    !travelSettings.get_boolean('glance-travel') && !travelCalls, 'No thanks restores Map without calling the service');
now = at(0);
tripSource.tick();
check(!tripSource.current.state && !tripSource.current.action && !tripSource.answerTravelConsent(true),
    'an answered prompt suppresses the early state and ignores another answer');
travelSettings.set_boolean('glance-travel-asked', false);
check(tripSource.answerTravelConsent(true) && travelSettings.get_boolean('glance-travel') &&
    travelSettings.get_boolean('glance-travel-asked') && travelActive && snapshots[0].details.location === tripDetails.location &&
    tripSource.current.state.kind === 'travel-offer' && tripSource.current.action?.name === 'Dentist' &&
    tripSource.current.action.label === 'Travel time' && !tripSource.current.action.busy && !tripSource.current.lockLine.text,
    'Turn on records consent and switches to offers from the active service');
const offerToken = tripSource.dismiss(tripSource.current.state);
check(expiresAt(offerToken, tripEvent.date) && snapshots[0].offerDismissed && !snapshots[0].dismissed && !tripSource.current.state,
    'offer dismissal is passed to the service separately from the event dismissal');
tripSource.undo(offerToken);
busy = true;
travel.changed();
check(tripSource.current.action.busy && tripSource.current.action.target === target, 'busy updates keep the action target and label');
const replacementTrip = {...tripEvent};
calendarUpdate({events: [replacementTrip], available: true, loading: false, pending: true, now});
check(snapshots[0].pending && (await tripSource.pressTravel(target)).kind === 'saved' &&
    pressedEvent === replacementTrip && pressedLocation === tripDetails.location,
    'the original press reaches the service with the expected location while replacement details are pending');
calendarUpdate({events: [replacementTrip], available: true, loading: false, pending: false, now});
await flush();
check(tripSource.current.action.target === target, 'the offer retains its target across calendar refresh');
check(tripSource.undoTravel('place') && undone === 'place', 'the source forwards travel Undo');
route = {leaveBy: at(60), mode: 'car', minutes: 20};
now = at(60);
edge = +now + 20;
travel.changed();
check(!tripSource.current.clockLine.urgent, 'no tertiary line before leave-by');
now = new Date(edge + 1);
await new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, 40, () => {
    resolve();
    return GLib.SOURCE_REMOVE;
}));
check(tripSource.current.state.kind === 'leave' && tripSource.current.clockLine.urgent &&
    tripSource.current.lockLine.urgent && tripSource.current.calendarTitle === 'Leave now',
    'the service edge is scheduled without a new clock minute');
travelSession.isLocked = true;
travelSession.emit('updated');
check(!travelActive && tripSource.current.lockLine.text === 'Dentist leave now' && !tripSource.current.action,
    'locking preserves the cached route line and removes actions');
pressedEvent = null;
check((await tripSource.pressTravel(target)).kind === 'cancelled' && !pressedEvent, 'a stale press cannot call the locked service');
travelSettings.set_boolean('glance-travel', false);
check(!tripSource.current.lockLine.text, 'turning off drops cached travel from the source immediately');
travelSettings.set_boolean('glance-travel-asked', false);
travelSettings.set_boolean('glance-travel', true);
check(travelSettings.get_boolean('glance-travel-asked') && !travelActive, 'enabling from Settings records the answer even while locked');
travelSettings.set_boolean('glance-travel', false);
check(travelSettings.get_boolean('glance-travel-asked'), 'turning travel off keeps the answer');
travelSession.isLocked = false;
travelSession.emit('updated');
const unlinked = {...tripEvent, id: 'unlinked'};
const remote = {...tripEvent, id: 'remote'};
tripSource._lookup = async id => id === remote.id ? {...tripDetails, link: meet} : tripDetails;
travelSettings.set_boolean('glance-travel-asked', false);
now = at(0);
calendarUpdate({events: [remote], available: true, loading: false, pending: false, now});
await flush();
check(!tripSource.current.state, 'a meeting link excludes the local offer even at the three-hour edge');
calendarUpdate({events: [unlinked], available: true, loading: false, pending: false, now});
await flush();
const goneTarget = tripSource.current.action.target;
calendarUpdate({events: [], available: true, loading: false, pending: false, now});
check(tripSource.answerTravelConsent(true) && (await tripSource.pressTravel(goneTarget)).kind === 'cancelled' && !pressedEvent,
    'Turn on still answers the prompt when the event has gone');
tripSource.destroy();
check(stopped, 'destroy releases the injected travel service');

const warning = {id: 'KPHI.CF.W.0005', event: 'Coastal Flood Warning', level: 'warning',
    what: 'Flooding.', todo: 'Stay home.', hint: 'roads may flood', seen: +now, begins: +now,
    end: +at(120), url: 'https://forecast.weather.gov/MapClick.php?lat=39.10&lon=-74.50'};
const alertSettings = new Signals({'glance-weather-alerts': true, 'glance-hide-details': true});
const alertSession = Object.assign(new Signals(), {isLocked: false, isGreeter: false});
const alertWeather = Object.assign(new Signals(), {hasLocation: true, available: true, info: {
    is_valid: () => false, get_location: () => ({
        has_coords: () => true, get_coords: () => [39.1, -74.5], get_country: () => 'US',
    }),
}});
let alertStopped = false;
const alertSource = new GlanceSource(alertSettings, {
    now: () => now, wallClock, sessionMode: alertSession, weather: alertWeather, notifications, clockSettings,
    loadEvents: async () => () => () => {},
    alerts: {
        update(place, enabled) {
            return enabled && place?.country === 'US' && place.lat === 39.1 ? [warning] : [];
        },
        destroy() { alertStopped = true; },
    },
});
check(alertSource.current.action.label === 'Details' && alertSource.current.action.target === warning.id &&
    alertSource.current.action.name === warning.event && alertSource.current.alert.url === warning.url &&
    alertSource.current.alert.when === '2 PM' && alertSource.current.clockLine.text === 'Coastal Flood Warning · until 2 PM',
    'public warning details and 12-hour clock');
clockSettings.settings['clock-format'] = '24h';
clockSettings.emit('changed::clock-format');
check(alertSource.current.alert.when === '14:00', '24-hour warning time');
alertSession.isLocked = true;
alertSession.emit('updated');
check(!alertSource.current.action && alertSource.current.lockBelow.text === 'Coastal Flood Warning until 14:00',
    'lock keeps the warning below the weather');
alertSession.isLocked = false;
alertSession.emit('updated');
alertSettings.set_strv('glance-dismissed', []);
alertSource.dismiss(alertSource.current.state);
check(!alertSource.current.alert, 'a dismissed warning is hidden');
warning.end = +at(90);
alertSession.emit('updated');
check(!alertSource.current.alert, 'an earlier end keeps it hidden');
warning.end = +at(150);
alertSession.emit('updated');
check(alertSource.current.alert, 'an extension brings it back');
alertSession.isLocked = true;
warning.level = 'danger';
alertSession.emit('updated');
check(alertSource.current.danger && alertSource.current.clockLine.danger && alertSource.current.lockLine.danger &&
    !alertSource.current.lockBelow.danger, 'danger reaches the card and both replacing badges');
alertSettings.set_boolean('glance-weather-alerts', false);
check(!alertSource.current.alert && !alertSource.current.lockBelow.text && !alertSource.current.lockLine.danger,
    'switch clears the source');
alertSource.destroy();
check(alertStopped, 'destroy releases warnings');
print(`glance-source-test: ${checks} checks passed`);
