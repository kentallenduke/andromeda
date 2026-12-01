import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {browserFor, encodeFrame, FrameDecoder, MAX_FRAME_BYTES, SnapshotPacer,
    validateDownloadsMessage} from '../lib/browserDownloads.js';

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

function equal(actual, expected, message) {
    assert(JSON.stringify(actual) === JSON.stringify(expected),
        `${message}: got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);
}

function throws(fn, message) {
    try {
        fn();
    } catch {
        return;
    }
    throw new Error(message);
}

const message = {type: 'downloads', items: [{name: 'Résumé あ 😀'}]};
const frame = encodeFrame(message);
equal(new DataView(frame.buffer).getUint32(0, true), frame.length - 4, 'frame length is little endian');
for (let split = 1; split < frame.length; split++) {
    const decoder = new FrameDecoder();
    equal(decoder.push(frame.subarray(0, split)), [], 'partial frame');
    equal(decoder.push(frame.subarray(split)), [message], 'split frame round trip');
    decoder.finish();
}
const together = new Uint8Array(frame.length * 2);
together.set(frame);
together.set(frame, frame.length);
equal(new FrameDecoder().push(together), [message, message], 'multiple messages per read');
const oversized = new Uint8Array(4);
new DataView(oversized.buffer).setUint32(0, MAX_FRAME_BYTES + 1, true);
throws(() => new FrameDecoder().push(oversized), 'oversized header should reject immediately');
throws(() => encodeFrame('x'.repeat(MAX_FRAME_BYTES)), 'oversized payload should reject');
throws(() => new FrameDecoder().push(new Uint8Array(4)), 'zero-length frame should reject');
throws(() => new FrameDecoder().push(Uint8Array.of(1, 0, 0, 0, 255)), 'invalid UTF-8 should reject');
throws(() => new FrameDecoder().push(Uint8Array.of(1, 0, 0, 0, 123)), 'invalid JSON should reject');
const incomplete = new FrameDecoder();
incomplete.push(frame.slice(0, -1));
throws(() => incomplete.finish(), 'truncated frame should reject');

const raw = {id: '1', name: ' A/\nB ', path: '/home/user/A', received: 8.4, total: 4.7,
    state: 'active', canPause: true, canResume: 1, url: 'https://example.test/private'};
equal(validateDownloadsMessage({type: 'downloads', items: [
    raw, {...raw, received: -1}, {...raw, total: Infinity}, {...raw, path: 'relative'},
    {...raw, id: 'x\0y'}, {...raw, name: '\ud800'}, {...raw, state: 'complete'}, null,
]}), [{id: '1', name: 'A_B', path: '/home/user/A', received: 4, total: 4, state: 'active',
    canPause: true, canResume: false, canCancel: false, origin: '', mime: '', partialSuffix: ''}], 'validated snapshot');
equal(validateDownloadsMessage({type: 'action', items: []}), null, 'unexpected type');
equal(validateDownloadsMessage({type: 'downloads', items: {}}), null, 'unexpected payload');
equal(validateDownloadsMessage({type: 'downloads', items: []}), [], 'empty snapshot');
equal(validateDownloadsMessage({type: 'downloads', items: Array(40).fill(raw)}).length, 32, 'snapshot limit');

for (const [exe, label, family] of [
    ['brave-origin', 'Brave', 'chromium'], ['chrome', 'Chrome', 'chromium'],
    ['google-chrome-beta', 'Chrome', 'chromium'], ['chromium-browser', 'Chromium', 'chromium'],
    ['msedge', 'Edge', 'chromium'], ['microsoft-edge-stable', 'Edge', 'chromium'],
    ['vivaldi-bin', 'Vivaldi', 'chromium'], ['firefox-bin', 'Firefox', 'firefox'],
    ['librewolf', 'Firefox', 'firefox'], ['zen-browser', 'Firefox', 'firefox'],
]) {
    equal(browserFor(exe, [], null), {label, family, partialSuffix: family === 'firefox' ? '.part' : '.crdownload'},
        `browser from ${exe}`);
}
equal(browserFor('', [], 'org.mozilla.firefox'), {label: 'Firefox', family: 'firefox', partialSuffix: '.part'}, 'Flatpak');
equal(browserFor('unknown', ['/path/manifest.json', 'addon@example.test'], null),
    {label: 'Browser', family: 'firefox', partialSuffix: '.part'}, 'Firefox arguments');
equal(browserFor('unknown', ['chrome-extension://capgaddkbamplhgooopknikmbilgjdgd/'], null),
    {label: 'Browser', family: 'chromium', partialSuffix: '.crdownload'}, 'Chromium arguments');
equal(browserFor('unknown', [], null), {label: 'Browser', family: '', partialSuffix: ''}, 'unknown browser');

let now = 0;
const pacer = new SnapshotPacer(() => now);
const sent = [];
const sendSnapshot = () => {
    const items = pacer.take();
    if (items !== null)
        sent.push([now, items]);
};
pacer.replay();
assert(pacer.delay() === null, 'no replay before receiving a snapshot');
pacer.replace(['active']);
sendSnapshot();
for (now = 10; now < 250; now += 10) {
    pacer.replace([now]);
    sendSnapshot();
}
now = 249;
pacer.replace(['paused']);
sendSnapshot();
equal(pacer.delay(), 1, 'burst schedules a wakeup at the send boundary');
now = 250;
sendSnapshot();
assert(pacer.delay() === null, 'latest snapshot delivered without another update');
now = 275;
pacer.replay();
sendSnapshot();
equal(pacer.delay(), 225, 'owner replay uses the same rate limit');
now = 500;
sendSnapshot();
now = 749;
pacer.replace([]);
sendSnapshot();
now = 750;
sendSnapshot();
equal(sent, [[0, ['active']], [250, ['paused']], [500, ['paused']], [750, []]],
    'newest snapshot, owner replay, and empty snapshot all share one pacing window');

const background = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent()
    .resolve_relative_path('browser/background.js');
const loadBackground = new Function('globalThis', 'Date', new TextDecoder().decode(background.load_contents(null)[1]));
const settle = () => new Promise(resolve => GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
    resolve();
    return GLib.SOURCE_REMOVE;
}));

function event() {
    const listeners = [];
    return {listeners, addListener: fn => listeners.push(fn), emit: value => listeners.forEach(fn => fn(value))};
}

function fakeBrowser(history = [], firefox = false) {
    const timers = new Map();
    const alarms = new Map();
    const ports = [];
    const calls = [];
    const queries = [];
    const records = new Map(history.map(item => [item.id, item]));
    let now = Date.now();
    let nextId = 0;
    let stopped = false;
    class ClockDate extends Date {
        static now() {
            return now;
        }
    }
    const api = {
        alarms: {
            onAlarm: event(),
            async get(name) { return alarms.get(name); },
            create(name, info) {
                equal(info, {delayInMinutes: 1}, 'reconnect uses a one-shot one-minute alarm');
                alarms.set(name, {name, scheduledTime: now + info.delayInMinutes * 60000});
            },
            async clear(name) { return alarms.delete(name); },
        },
        downloads: {
            onCreated: event(), onChanged: event(), onErased: event(),
            async search(query) {
                queries.push(query);
                let results = [...records.values()].filter(item =>
                    (query.id === undefined || query.id === item.id) && (!query.state || query.state === item.state) &&
                    (!query.paused || item.paused) &&
                    (firefox || !query.endedAfter || Date.parse(item.endTime) >= Date.parse(query.endedAfter)));
                if (query.orderBy)
                    results = results.sort((a, b) => Date.parse(b.endTime) - Date.parse(a.endTime));
                return results.slice(0, query.limit ?? results.length);
            },
            async pause(id) { calls.push(['pause', id]); },
            async resume(id) { calls.push(['resume', id]); throw new Error('already resumed'); },
            async cancel(id) { calls.push(['cancel', id]); },
        },
        runtime: {
            onStartup: event(),
            connectNative(name) {
                equal(name, 'io.github.kentallenduke.andromeda_stash', 'native host name');
                const connection = {
                    messages: [], onMessage: event(), onDisconnect: event(), closed: false,
                    postMessage(data) {
                        assert(!this.closed, 'posted to an open port');
                        this.messages.push(data);
                    },
                    disconnect() {
                        this.closed = true;
                        this.onDisconnect.emit();
                    },
                };
                ports.push(connection);
                return connection;
            },
        },
    };
    const signals = [api.downloads.onCreated, api.downloads.onChanged, api.downloads.onErased,
        api.runtime.onStartup, api.alarms.onAlarm];
    const globals = {
        [firefox ? 'browser' : 'chrome']: api,
        setTimeout(fn, delay) {
            const id = ++nextId;
            timers.set(id, {fn, time: now + delay});
            return id;
        },
        clearTimeout: id => timers.delete(id),
    };
    function startWorker() {
        stopped = false;
        loadBackground(globals, ClockDate);
        for (const signal of signals)
            equal(signal.listeners.length, 1, 'listener registered synchronously');
    }
    startWorker();
    return {
        ports, calls, queries, records, api, timers, alarms, startWorker,
        stopWorker() {
            stopped = true;
            timers.clear();
            for (const signal of signals)
                signal.listeners.length = 0;
        },
        get items() { return ports.at(-1)?.messages.at(-1)?.items; },
        get now() { return now; },
        async advance(ms) {
            const deadline = now + ms;
            for (;;) {
                const next = [...timers.entries()].sort((a, b) => a[1].time - b[1].time)[0];
                const alarm = [...alarms.values()].sort((a, b) => a.scheduledTime - b.scheduledTime)[0];
                if (alarm && alarm.scheduledTime <= deadline && alarm.scheduledTime <= (next?.[1].time ?? Infinity)) {
                    now = alarm.scheduledTime;
                    alarms.delete(alarm.name);
                    if (stopped)
                        startWorker();
                    api.alarms.onAlarm.emit(alarm);
                    await settle();
                    continue;
                }
                if (!next || next[1].time > deadline)
                    break;
                const [id, {fn, time}] = next;
                now = time;
                timers.delete(id);
                fn();
                await settle();
            }
            now = deadline;
        },
    };
}

const download = {id: 10, state: 'in_progress', filename: '/tmp/Report.pdf', bytesReceived: 200,
    totalBytes: 500, mime: 'application/pdf'};
const chrome = fakeBrowser();
await settle();
equal(chrome.ports.length, 0, 'no idle port');
equal(chrome.timers.size, 0, 'no idle timers');
equal(chrome.queries[0], {state: 'in_progress'}, 'startup search');
chrome.records.set(10, download);
chrome.api.downloads.onCreated.emit(download);
await settle();
equal(chrome.items, [{id: '10', name: 'Report.pdf', path: '/tmp/Report.pdf', received: 200, total: 500,
    state: 'active', canPause: true, canResume: false, canCancel: true, mime: 'application/pdf'}], 'active snapshot');
const firstPort = chrome.ports[0];
await chrome.advance(999);
equal(firstPort.messages.length, 1, 'no poll before one second');
chrome.records.set(10, {...download, bytesReceived: 350});
await chrome.advance(1);
equal(chrome.items[0].received, 350, 'one-second poll updates received bytes');
chrome.records.set(10, {...download, bytesReceived: 0, totalBytes: 0});
await chrome.advance(1000);
equal([chrome.items[0].received, chrome.items[0].total], [350, 500], 'a resume\'s 0 of unknown size keeps the last counts');
await chrome.advance(1000);
equal(chrome.items[0].received, 350, 'still held 1 s after the zero report');
await chrome.advance(1000);
equal(chrome.items[0].received, 350, 'still held 2 s after the zero report');
await chrome.advance(1000);
equal([chrome.items[0].received, chrome.items[0].total], [0, 0], 'a restart that stays at zero shows its real counts after 3 s');
chrome.records.set(10, {...download, bytesReceived: 400});
await chrome.advance(1000);
equal(chrome.items[0].received, 400, 'real counts replace the kept ones');
chrome.records.set(10, {...download, bytesReceived: 0, totalBytes: 0});
await chrome.advance(1000);
equal(chrome.items[0].received, 400, 'a later resume holds the new counts again');
chrome.records.set(10, {...download, bytesReceived: 350});
await chrome.advance(1000);
chrome.records.set(10, {...download, paused: true, canResume: true});
chrome.api.downloads.onChanged.emit({id: 10, paused: {current: true}});
await settle();
equal(chrome.items[0].state, 'paused', 'paused mapping');
assert(chrome.items[0].canResume && chrome.items[0].canCancel && !chrome.items[0].canPause, 'paused actions');
equal(chrome.timers.size, 0, 'paused downloads stop polling');
for (const action of ['pause', 'resume', 'cancel', 'erase'])
    firstPort.onMessage.emit({type: 'action', id: '10', action});
firstPort.onMessage.emit({type: 'action', id: '10.0', action: 'pause'});
await settle();
equal(chrome.calls, [['pause', 10], ['resume', 10], ['cancel', 10]], 'valid actions only, promise errors ignored');

chrome.records.set(10, {...download, state: 'complete', endTime: new Date(chrome.now).toISOString()});
chrome.records.set(11, {...download, id: 11, state: 'interrupted', error: 'USER_CANCELED',
    endTime: new Date(chrome.now).toISOString()});
chrome.api.downloads.onChanged.emit({id: 10, state: {current: 'complete'}});
await settle();
equal(chrome.items.map(item => item.state), ['done'], 'completed item kept, canceled item omitted');
await chrome.advance(4999);
assert(!firstPort.closed, 'finished item holds the port for five seconds');
await chrome.advance(1);
assert(firstPort.closed && !chrome.items.length, 'expired snapshot clears and closes the port');

const firefox = fakeBrowser([
    {...download, id: 1, filename: '', finalUrl: 'https://example.test/A%20file?secret=value', totalBytes: -1},
    {...download, id: 2, state: 'interrupted', error: 'USER_CANCELED', paused: true, canResume: true},
    {...download, id: 3, state: 'complete', filename: '/tmp/old.pdf'},
], true);
await settle();
equal(firefox.items.map(item => [item.name, item.total, item.state]),
    [['A file', 0, 'active'], ['Report.pdf', 500, 'paused']], 'Firefox paused and URL fallback mapping');
assert(!JSON.stringify(firefox.items).includes('example.test'), 'snapshot omits URLs');
firefox.records.set(1, {...download, id: 1, state: 'interrupted', error: 'NETWORK_FAILED',
    filename: '', finalUrl: 'https://example.test/%ZZ', url: 'https://example.test/'});
firefox.api.downloads.onChanged.emit({id: 1, state: {current: 'interrupted'}});
await settle();
equal(firefox.items.map(item => [item.name, item.state]), [['Download', 'failed'], ['Report.pdf', 'paused']],
    'Firefox interruption uses the event timestamp');
await firefox.advance(5000);
equal(firefox.items.map(item => item.state), ['paused'], 'Firefox failure expires while paused item stays');
firefox.records.delete(2);
firefox.api.downloads.onErased.emit(2);
await settle();
assert(firefox.ports[0].closed, 'onErased clears the last item');

const reconnect = fakeBrowser([download]);
await settle();
reconnect.ports[0].onMessage.emit({type: 'unavailable'});
equal(reconnect.alarms.size, 1, 'unavailable schedules a retry');
reconnect.records.delete(10);
reconnect.api.downloads.onErased.emit(10);
await settle();
equal(reconnect.alarms.size, 1, 'an empty snapshot preserves the unavailable back-off');
reconnect.stopWorker();
reconnect.startWorker();
await settle();
equal(reconnect.ports.length, 1, 'a restarted worker respects the pending alarm');
await reconnect.advance(59999);
reconnect.records.set(11, {...download, id: 11});
reconnect.api.downloads.onCreated.emit({id: 11});
await settle();
equal(reconnect.ports.length, 1, 'unavailable delays retries for one minute');
reconnect.stopWorker();
await reconnect.advance(1);
equal(reconnect.ports.length, 2, 'alarm wakes a stopped worker and reconnects a download');
equal(reconnect.alarms.size, 0, 'one-shot retry consumed');

const disconnect = fakeBrowser([{...download, paused: true}]);
await settle();
disconnect.ports[0].disconnect();
await disconnect.advance(4999);
equal(disconnect.ports.length, 1, 'first disconnect waits five seconds');
equal(disconnect.alarms.size, 0, 'first disconnect uses a timer');
await disconnect.advance(1);
equal(disconnect.ports.length, 2, 'first disconnect retry');
disconnect.ports[1].disconnect();
disconnect.stopWorker();
await disconnect.advance(59999);
equal(disconnect.ports.length, 2, 'subsequent disconnect waits a minute');
await disconnect.advance(1);
equal(disconnect.ports.length, 3, 'alarm retries a paused download without progress polling');

disconnect.ports[2].disconnect();
equal(disconnect.alarms.size, 1, 'another disconnect schedules a one-minute retry');
disconnect.stopWorker();
disconnect.startWorker();
await settle();
equal(disconnect.ports.length, 3, 'a restarted worker respects the disconnect alarm');
disconnect.records.set(10, {...download, state: 'complete', endTime: new Date(disconnect.now).toISOString()});
disconnect.api.downloads.onChanged.emit({id: 10, state: {current: 'complete'}});
await settle();
await disconnect.advance(4999);
equal(disconnect.alarms.size, 1, 'a recent completion keeps the disconnect alarm');
await disconnect.advance(1);
equal(disconnect.alarms.size, 0, 'an empty snapshot clears the disconnect alarm');
disconnect.records.set(11, {...download, id: 11, paused: true});
disconnect.api.downloads.onCreated.emit({id: 11});
await settle();
equal(disconnect.ports.length, 4, 'a new download opens a port immediately');
disconnect.ports[3].disconnect();
await disconnect.advance(4999);
equal(disconnect.ports.length, 4, 'the new download gets a five-second first retry');
equal(disconnect.alarms.size, 0, 'the old one-minute back-off was reset');
await disconnect.advance(1);
equal(disconnect.ports.length, 5, 'the new download reconnects after five seconds');

print('Browser download framing, validation, detection, and background checks passed.');

const scratch = GLib.dir_make_tmp('andromeda-browser-test-XXXXXX');
const source = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().get_path();
try {
    const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.STDERR_PIPE});
    GLib.mkdir_with_parents(`${scratch}/real-home/user`, 0o700);
    Gio.File.new_for_path(`${scratch}/system-home`).make_symbolic_link('real-home', null);
    launcher.setenv('HOME', `${scratch}/system-home/user`, true);
    launcher.setenv('XDG_DATA_HOME', `${scratch}/system-home/user/test-data`, true);
    launcher.setenv('XDG_CONFIG_HOME', `${scratch}/real-home/user/.config`, true);
    const fixture = launcher.spawnv(['gjs', '-m', `${source}/tools/browser-host-fixture.js`, scratch, source]);
    const [, , errors] = fixture.communicate_utf8(null, null);
    if (!fixture.get_successful())
        printerr(errors);
    fixture.wait_check(null);
    const warnings = errors.split('\n').filter(line => line.includes('skipping a symlink'));
    equal(warnings.length, 7, 'three managed symlinks warn once on each of two enables, and Chrome warns during status');
    equal(warnings.some(line => line.includes(scratch) || line.includes('NativeMessagingHosts') ||
        line.includes('/chromium')), false, 'symlink warnings omit path contents');
    const firefoxWarnings = errors.split('\n').filter(line => line.includes('Injected Firefox sandbox filesystem failure'));
    equal(firefoxWarnings.length, 2, 'each Firefox sandbox failure warns once while native hosts are set up or removed');
    equal(errors.split('\n').filter(line => line.includes('Injected bind-mount manifest failure')).length, 1,
        'a failed Firefox manifest copy warns once and does not fail setup');
    equal(errors.split('\n').filter(line => line.includes('Injected unreadable browser setup file')).length, 5,
        'each failed Firefox, Flatpak Chromium or Flatpak Edge status check warns once');
    equal(errors.split('\n').filter(line => line.includes('Could not clean up Flatpak browser integration')).length, 1,
        'uninstall warns once for the malformed Brave override, then succeeds on retry');
} finally {
    Gio.Subprocess.new(['rm', '-rf', '--', scratch], Gio.SubprocessFlags.NONE).wait_check(null);
}
