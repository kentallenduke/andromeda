import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {glanceState, glanceTexts, nextGlanceChange, sameGlanceWinner} from '../lib/glance.js';
import {lookupMeetingLink} from '../lib/glanceMeeting.js';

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
        return [true, {as_ical_string: () => `BEGIN:VEVENT\r\nURL:${value}\r\nEND:VEVENT`}];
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
check(await lookupMeetingLink(instance, cancel, backend) === zoom && reads.length === 1 &&
    reads[0][0] === 'series' && reads[0][1] === rid && reads[0][2] === cancel, 'look up a recurring instance first');
objects.delete(rid);
check(await lookupMeetingLink(instance, cancel, backend) === meet && reads.length === 3 &&
    reads[1][1] === rid && reads[2][1] === null, 'a missing instance falls back to the master');
check(await lookupMeetingLink(series, cancel, backend) === meet && reads.length === 4 && reads[3][1] === null,
    'a nonrecurring ID asks for the master directly');
objects.set(rid, '');
check(await lookupMeetingLink(instance, cancel, backend) === null && reads.length === 5,
    'an existing exception with no meeting link stands on its own');
check(await lookupMeetingLink('missing\nseries\n', cancel, backend) === null && reads.length === 5,
    'a missing source never connects');
check(await lookupMeetingLink('invalid fixture ID', cancel, backend) === null, 'a malformed stock ID never connects');
check(await lookupMeetingLink(`${series}\n`, cancel, backend) === null && reads.length === 5,
    'an extra separator cannot make the lookup read a different event');
objects.set(rid, failed);
check(await lookupMeetingLink(instance, cancel, backend).catch(error => error) === failed && reads.length === 6,
    'an unrelated lookup error never falls back');
const registry = deferred();
const interrupted = lookupMeetingLink(instance, cancel, {...backend, registry: () => registry.promise});
await Promise.resolve();
cancel.cancel();
registry.resolve({ref_source: () => sourceRecord});
check(await interrupted === null && reads.length === 6, 'canceling during registry creation never starts a calendar lookup');

// Run the shared source against fake Shell signals, with controllable async replies.
class Signals {
    constructor(settings = {}) { this.settings = settings; this.signals = new Map(); }
    _init() {}
    connectObject(...args) {
        const owner = args.pop();
        this.signals.set(owner, args);
    }
    disconnectObject(owner) { this.signals.delete(owner); }
    emit(name) {
        for (const args of this.signals.values()) {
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
}
const wallClock = new Signals();
const sessionMode = Object.assign(new Signals(), {isGreeter: false, isLocked: false});
const main = {sessionMode, panel: {statusArea: {dateMenu: {_clock: wallClock}}}};
const gobject = {Object: Signals, registerClass: (_props, Klass) => class extends Klass {
    constructor(...args) { super(); this._init(...args); }
}};
const timeouts = new Set();
let nextTimeout = 0;
const requests = [];
const getLink = (id, cancellable) => {
    const reply = deferred();
    requests.push({id, cancellable, ...reply});
    return reply.promise;
};
const start = new Date(Date.now() + 15 * 60_000);
const event = {id: instance, date: start, end: new Date(+start + 45 * 60_000), summary: 'Review'};
const second = {...event, id: 'book\nsecond\n', summary: 'Other'};
let update, events = [event], releasedEvents = 0;
const loadDashboard = async () => ({watchNextEvents(_owner, callback) {
    update = callback;
    return () => releasedEvents++;
}});
const file = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().resolve_relative_path('lib/glanceSource.js');
const sourceCode = new TextDecoder().decode(file.load_contents(null)[1]).replace(/^import .+;\n/gmu, '')
    .replaceAll('export function', 'function').replace("import('./widgets/dashboard.js')", 'loadDashboard()');
const retain = new Function('Main', 'Gio', 'GLib', 'GObject', 'glanceState', 'glanceTexts', 'nextGlanceChange',
    'sameGlanceWinner', 'lookupMeetingLink', 'loadDashboard', 'logError', `${sourceCode}; return retainGlanceSource;`)(
    main, {Settings: Signals, Cancellable: Gio.Cancellable}, {
        DateTime: GLib.DateTime,
        timeout_add_seconds() { timeouts.add(++nextTimeout); return nextTimeout; },
        source_remove(id) { timeouts.delete(id); },
    }, gobject, glanceState, glanceTexts, nextGlanceChange, sameGlanceWinner, getLink, loadDashboard, error => { throw error; });
const settings = new Signals();
sessionMode.isGreeter = true;
check(retain(settings) === null, 'the greeter never retains a source');
sessionMode.isGreeter = false;
const {source, release} = retain(settings);
const otherSurface = retain(settings);
check(otherSurface.source === source, 'all surfaces share a lookup');
let changes = 0;
source.connectObject('changed', () => changes++, {});
const flush = async () => { await Promise.resolve(); await Promise.resolve(); };
await flush();
const send = (now = new Date()) => update({events, available: true, now});
send();
check(source.current.state.event === event && !source.current.meetingLink && requests.length === 1 && changes === 1,
    'the event is published before the first lookup finishes');
source.tick(new Date(+start - 3 * 60_000));
source.tick(start);
check(requests.length === 1 && source.current.state.kind === 'event-now', 'countdown and transition keep the single lookup');
requests[0].resolve(meet);
await flush();
check(source.current.meetingLink === meet && changes === 4, 'the link is published by its own changed signal');
events = [{...event}];
send(start);
check(requests.length === 2 && source.current.meetingLink === meet, 'an update of the same event refreshes its link');
events = [second];
send(start);
check(requests[1].cancellable.is_cancelled() && requests.length === 3 && !source.current.meetingLink,
    'a different winner clears the link and cancels the old lookup');
requests[1].resolve(meet);
await flush();
check(!source.current.meetingLink, 'a late result from the old winner is ignored');
sessionMode.isLocked = true;
sessionMode.emit('updated');
check(requests[2].cancellable.is_cancelled() && !source.current.meetingLink, 'locking cancels the pending lookup');
requests[2].resolve(zoom);
await flush();
check(!source.current.meetingLink && source.current.state.event === second, 'the lock still has event text without the link');
sessionMode.isLocked = false;
sessionMode.emit('updated');
check(requests.length === 4 && !source.current.meetingLink, 'unlocking can restart the lookup');
requests[3].reject(new Error('No calendar typelib'));
await flush();
check(!source.current.meetingLink, 'a failed lookup leaves the event without a link');
send(start);
check(requests.length === 4, 'a failed lookup is not retried on ticks');
events = [{...second}];
send(start);
otherSurface.release();
check(!requests[4].cancellable.is_cancelled(), 'releasing one surface leaves the shared lookup active');
release();
check(requests[4].cancellable.is_cancelled() && !timeouts.size && releasedEvents === 3 &&
    !wallClock.signals.size && !sessionMode.signals.size && !settings.signals.size, 'the last release cancels and disconnects the source');
const releasedChanges = changes;
requests[4].resolve(zoom);
await flush();
check(changes === releasedChanges, 'a reply after release is ignored');

const flight = {...event, id: 'book\nflight\n', summary: 'Flight to Denver (UA 1234)'};
const flightWatch = retain(settings);
await flush();
let flightChanges = 0;
flightWatch.source.connectObject('changed', () => flightChanges++, {});
events = [flight];
send(new Date(+start - 180_000));
check(flightWatch.source.current.state.kind === 'flight-departs' && !flightWatch.source.current.meetingLink &&
    requests.length === 5, 'a departure never looks up a meeting link');
flightWatch.source.tick(new Date(+start - 120_000));
check(flightChanges === 1, 'clock minutes do not emit changes for a departure with a fixed time');
flightWatch.source.tick(start);
check(flightWatch.source.current.state.kind === 'flight-lands' && !flightWatch.source.current.meetingLink &&
    requests.length === 5, 'a landing never looks up a meeting link');
const laterFlight = {...flight, date: new Date(+start + 15 * 60_000)};
events = [event, laterFlight];
send(new Date(+start - 120_000));
const pending = requests[5];
check(flightWatch.source.current.state.kind === 'event-soon' && requests.length === 6 && pending.id === event.id &&
    !pending.cancellable.is_cancelled(), 'an upcoming meeting starts a lookup over a departing flight');
flightWatch.source.tick(start);
check(flightWatch.source.current.state.event === laterFlight && requests.length === 6 && pending.cancellable.is_cancelled(),
    'the flight returns at the meeting start and cancels its pending lookup');
pending.resolve(zoom);
await flush();
check(!flightWatch.source.current.meetingLink, 'a late meeting reply never reveals Join for a flight');
flightWatch.release();
print(`glance-source-test: ${checks} checks passed`);
