import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {DownloadRates, DownloadStore, downloadStatus, isDownloadPlaceholder, normalizeDownload, PARTIAL_DOWNLOAD_SOURCE,
    PartialDownloadTracker, partialDownloadSuffix, publishToteDownloads,
    setToteDownloadSink, unpackDownloadSnapshot} from '../lib/toteDownloads.js';

const same = (actual, expected, message) => {
    if (JSON.stringify(actual) !== JSON.stringify(expected))
        throw new Error(`${message}: got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);
};
const raw = {id: '1', name: 'Plan.pdf', received: 2000, total: 5000, state: 'active', origin: 'Brave'};
const item = overrides => normalizeDownload({...raw, ...overrides});
same(item({name: '  Plan\n/\\\x85.pdf ', origin: ' Bra\x7fve ', received: 6.9, total: 5.2,
    path: '/tmp/Plan.pdf', canPause: true, canResume: 1, canCancel: true, mime: 'application/pdf',
    partialSuffix: '.crdownload', ignored: true}),
{id: '1', name: 'Plan__.pdf', path: '/tmp/Plan.pdf', received: 5, total: 5, state: 'active',
    canPause: true, canResume: false, canCancel: true, origin: 'Brave', mime: 'application/pdf',
    partialSuffix: '.crdownload'}, 'clamp, clean, and retain only allowed fields');
same(item({name: '🍎'.repeat(300), origin: 'a'.repeat(70), total: 0.3, received: 57.8,
    id: 'A'.repeat(64), path: `/${'a'.repeat(4095)}`, mime: 3, partialSuffix: '.tmp'}),
{id: 'A'.repeat(64), name: '🍎'.repeat(255), path: `/${'a'.repeat(4095)}`,
    received: 57, total: 0, state: 'active', canPause: false, canResume: false, canCancel: false,
    origin: 'a'.repeat(64), mime: '', partialSuffix: ''}, 'limits and unknown total');
same(item({partialSuffix: '.part'}).partialSuffix, '.part', 'Firefox suffix');
same(normalizeDownload(null), null, 'reject null');
for (const invalid of [
    {id: ''}, {id: 1}, {id: 'A'.repeat(65)}, {name: '\n\0 '}, {name: 1}, {name: undefined},
    {path: 1}, {path: 'tmp/test'}, {path: '/tmp/has\0nul'}, {path: `/${'a'.repeat(4096)}`},
    {state: 'interrupted'}, {state: undefined},
    ...['received', 'total'].flatMap(field => [undefined, null, '5', true, Infinity, -Infinity, NaN, -1]
        .map(value => ({[field]: value}))),
])
    same(item(invalid), null, `reject ${Object.keys(invalid)} = ${Object.values(invalid)}`);

const unpackField = (key, type, value) =>
    unpackDownloadSnapshot(new GLib.Variant('aa{sv}', [{[key]: new GLib.Variant(type, value)}]))[0];
for (const key of ['received', 'total']) {
    for (const signature of ['t', 'u', 'x', 'i', 'd'])
        same(unpackField(key, signature, 40), {[key]: 40}, `accept D-Bus ${key} as ${signature}`);
    for (const [signature, value] of [['n', 40], ['q', 40], ['y', 40], ['b', true], ['s', '40'],
        ['v', new GLib.Variant('i', 40)]])
        same(unpackField(key, signature, value), undefined, `reject D-Bus ${key} as ${signature}`);
    for (const value of [-1, Infinity, NaN])
        same(item(unpackField(key, 'd', value)), null, `reject invalid D-Bus ${key}`);
}
for (const [key, field] of ['id', 'name', 'path', 'state', 'origin', 'mime'].map(name => [name, name])
    .concat([['partial-suffix', 'partialSuffix']])) {
    same(unpackField(key, 's', ''), {[field]: ''}, `accept D-Bus string for ${key}`);
    same(unpackField(key, 'o', '/file'), undefined, `reject D-Bus object path for ${key}`);
    same(unpackField(key, 'g', 'i'), undefined, `reject D-Bus type signature for ${key}`);
}
for (const [key, field] of [['can-pause', 'canPause'], ['can-resume', 'canResume'], ['can-cancel', 'canCancel']]) {
    same(unpackField(key, 'b', false), {[field]: false}, `accept D-Bus boolean for ${key}`);
    same(unpackField(key, 's', 'true'), undefined, `reject D-Bus string for ${key}`);
}
same(unpackField('unknown', 's', 'ignored'), {}, 'ignore unrecognized D-Bus key');
const snapshot = new GLib.Variant('aa{sv}', Array.from({length: 40}, (_, id) =>
    ({id: new GLib.Variant('s', String(id))})));
let unpacked = 0;
const limited = unpackDownloadSnapshot({
    n_children: () => snapshot.n_children(),
    get_child_value(index) {
        unpacked++;
        return snapshot.get_child_value(index);
    },
});
same(unpacked, 32, 'only 32 raw snapshot items read');
same(limited.map(({id}) => id), Array.from({length: 32}, (_, id) => String(id)), 'read first 32 snapshot items');

const changes = [];
const store = new DownloadStore(rowsChanged => changes.push(rowsChanged));
same(store.summary(), {count: 0, fraction: null}, 'empty summary');
const known = {...raw, path: '/tmp/Plan ready.pdf', canCancel: true};
const unknown = {...raw, id: '2', name: 'Download.zip', total: 0, received: 1e9, origin: 'Firefox'};
const paused = {...raw, id: '3', path: '/tmp/paused', state: 'paused', received: 4000, total: 10000, canResume: true};
store.setSource('one', [known, null, unknown, {...unknown, received: 0}]);
same(store.summary(), {count: 2, fraction: 0.4}, 'mixed totals');
const calls = [];
const actions = (...args) => calls.push(args);
store.setSource('two', [paused], actions);
same(store.items().map(({key, id}) => [key, id]), [['two', '3'], ['one', '2'], ['one', '1']], 'newest first');
store.act('two', '3', 'resume');
store.act('two', '3', 'pause');
store.act('two', 'missing', 'cancel');
store.act('two', '3', '__proto__');
same(calls, [['3', 'resume']], 'dispatch allowed actions to the owning source');
const uri = path => Gio.File.new_for_path(path).get_uri();
same([...store.hiddenUris()], [uri(known.path), uri(paused.path)], 'active and paused paths are hidden as URIs');
store.setSource('one', [unknown, {...known, received: 2500}]);
same(store.items().map(item => item.id), ['3', '2', '1'], 'updates keep the first-seen order');
store.setSource('one', [{...known, received: 2500}, {...unknown, partialSuffix: '.part'}]);
store.setSource('two', [{...paused, path: '/tmp/new'}], actions);
store.setSource('one', [{...known, received: 2500, canCancel: false}, unknown]);
store.setSource('one', [{...known, state: 'done'}, {...unknown, state: 'failed'}]);
same([...store.hiddenUris()], [uri('/tmp/new')], 'terminal states unhide their paths');
same(store.summary(), {count: 1, fraction: 0.4}, 'terminal items are excluded from the ring');
store.removeSource('one');
store.setSource('two', []);
store.removeSource('missing');
same(changes, [true, true, false, true, false, true, true, true], 'row changes, display updates, and no-ops');
same(store.items(), [], 'empty snapshot and source removal');
store.setSource('unknown', [unknown]);
same(store.summary(), {count: 1, fraction: null}, 'only unknown totals');
store.setSource('known', [known, paused]);
same(store.summary(), {count: 3, fraction: 0.4}, 'known totals aggregated across items');
store.removeSource('unknown');
same(store.summary(), {count: 2, fraction: 0.4}, 'only known totals');
store.setSource('known', [known, {...known, id: '4', path: '/tmp/./Plan ready.pdf'}]);
same([...store.hiddenUris()], [uri(known.path)], 'matching canonical paths are hidden once');
store.setSource('known', [{...known, received: Number.MAX_VALUE / 2, total: Number.MAX_VALUE},
    {...paused, received: Number.MAX_VALUE / 2, total: Number.MAX_VALUE}]);
same(store.summary(), {count: 2, fraction: 0.5}, 'large totals do not overflow when summed');

const bounded = new DownloadStore();
for (let index = 0; index < 9; index++)
    bounded.setSource(index, Array.from({length: 40}, (_, id) => ({...raw, id: String(id)})));
same(bounded.items().length, 256, '32 items per source, 8 sources');
same(bounded.items()[0].id, '31', 'extra items dropped');
same(bounded.items()[0].key, 7, 'extra source dropped');
bounded.removeSource(0);
bounded.setSource(8, [raw]);
same(bounded.items()[0].key, 8, 'removing a source frees a slot');

const size = bytes => GLib.format_size(bytes);
same(downloadStatus(item()), `${size(2000)} of ${size(5000)} · Brave`, 'known status');
same(downloadStatus(item({total: 0, origin: 'Firefox'})), `${size(2000)} · Firefox`, 'unknown status');
same(downloadStatus(item({state: 'paused'})), `Paused · ${size(2000)} of ${size(5000)}`, 'paused status');
same(downloadStatus(item({origin: 'From Pixel 9'})), `From Pixel 9 · ${size(2000)} of ${size(5000)}`, 'Swoop Share status');
same(downloadStatus(item({state: 'failed'})), 'Download failed', 'failure status');
same(downloadStatus(item({origin: ''})), `${size(2000)} of ${size(5000)} · Downloading`, 'missing origin');
same(downloadStatus(item({received: 45_200_000, total: 120_000_000}), 3_100_000),
    `${size(45_200_000)} of ${size(120_000_000)} · ${size(3_100_000)}/s · 25 sec left`, 'known total and speed');
same(downloadStatus(item({received: 45_200_000, total: 120_000_000, origin: 'Firefox'}), null),
    `${size(45_200_000)} of ${size(120_000_000)} · Firefox`, 'known total without a rate');
same(downloadStatus(item({received: 45_200_000, total: 0}), 3_100_000),
    `${size(45_200_000)} · ${size(3_100_000)}/s`, 'unknown total and known speed');
same(downloadStatus(item({received: 133_900_000, total: 0, origin: ''}), null),
    `${size(133_900_000)} · Downloading`, 'unknown total without a rate');
same(downloadStatus(item({state: 'paused'}), 1000), `Paused · ${size(2000)} of ${size(5000)}`, 'paused ignores speed');
same(downloadStatus(item({state: 'failed'}), 1000), 'Download failed', 'failed ignores speed');
same(downloadStatus(item({state: 'done'}), 1000), downloadStatus(item({state: 'done'})), 'done ignores speed');
same(downloadStatus(item({origin: 'From Pixel 9'}), 1000),
    `From Pixel 9 · ${size(2000)} of ${size(5000)}`, 'Swoop Share ignores speed');
same(downloadStatus(item({total: 0}), Number.MAX_VALUE), `${size(2000)} · ${size(2 ** 64 - 2048)}/s`,
    'the speed fits the GLib uint64 size argument');
for (const [seconds, left] of [[0, '5 sec'], [5, '5 sec'], [6, '10 sec'], [59, '60 sec'],
    [60, '1 min'], [61, '2 min'], [3599, '60 min'], [3600, '1 hr'], [3601, '1 hr 1 min'], [7199, '2 hr']]) {
    const total = 2000 + seconds * 1000;
    same(downloadStatus(item({total}), 1000), `${size(2000)} of ${size(total)} · ${size(1000)}/s · ${left} left`,
        `time left with ${seconds} seconds remaining`);
}

{
    let now = 0;
    const rates = new DownloadRates(() => now);
    const key = 'browser/1';
    const alpha = 1 - Math.exp(-1 / 3);
    same(rates.rateOf(key), null, 'unseen key');
    rates.sample(key, 100);
    rates.sample(key, 900, 249);
    rates.sample(key, 1100, 1000);
    same(rates.rateOf(key, 2000), null, 'warm-up requires a sample spanning at least two seconds');
    same(rates.rateExpiry(key), Infinity, 'warm-up has no displayed rate to expire');
    rates.sample(key, 3100, 2000);
    now = 2000;
    const rate = 1000 + (2000 - 1000) * alpha;
    same(rates.rateOf(key), rate, 'EMA starts at the first instantaneous rate and skips the sample at 249 ms');
    same(rates.rateExpiry(key), 7000, 'a visible rate expires five seconds after growth');
    rates.sample(key, 3600, 2250);
    const fast = rate + (2000 - rate) * (1 - Math.exp(-0.25 / 3));
    same(rates.rateOf(key, 2250), fast, 'accept a sample at exactly 250 ms');
    rates.sample(key, 3600, 3250);
    same(rates.rateExpiry(key), 7250, 'growth moves the deadline and same-size reads leave it unchanged');
    same(rates.rateOf(key, 7249), fast - fast * alpha, 'no progress decays the EMA');
    same(rates.rateOf(key, 7250), null, 'stall after exactly five seconds without bytes');
    rates.sample(key, 10, 3251);
    same(rates.rateOf(key, 3251), null, 'a decrease resets even within 250 ms');
    same(rates.rateExpiry(key), Infinity, 'a reset drops the old deadline');
    rates.sample(key, 2010, 5251);
    same(rates.rateOf(key, 5251), 1000, 'a restarted key seeds its rate again');
    rates.sample('/tmp/Plan.pdf.crdownload', 5, 2000);
    rates.sample('/tmp/Plan.pdf.crdownload', 2005, 4000);
    rates.retain(new Set(['/tmp/Plan.pdf.crdownload']));
    same(rates.rateOf(key, 5251), null, 'retain drops vanished or inactive keys');
    same(rates.rateOf('/tmp/Plan.pdf.crdownload', 5251), 1000, 'retain keeps live keys');
    same(rates.rateExpiry(key), Infinity, 'retaining only live keys drops the old deadline');
    rates.sample(key, 100, 5251);
    rates.sample(key, 100, 7251);
    same(rates.rateOf(key, 7251), 0, 'an active transfer with no byte movement has a zero EMA after warm-up');
    same(rates.rateExpiry(key), Infinity, 'a displayed zero-byte transfer needs no rate refresh');
    same(rates.rateOf(key, 10251), null, 'a zero-rate transfer also stalls after five seconds');
    rates.sample(key, 1100, 8251);
    same(rates.rateOf(key, 8251), 1000 * alpha, 'a first instantaneous rate of zero still seeds the EMA');
}
print('Stash download rates, warm-up, stall, and status rounding PASS');

for (const [leaf, expected] of [
    ['ubuntu-26.qjarrHNg.04-desktop-amd64.iso.part', 'ubuntu-26.04-desktop-amd64.iso'],
    ['a.b-C_d1e2.part', 'a'],
    ['a.abc-defg.iso.part', 'a.iso'],
    ['x.iso.part', 'x.iso'],
    ['a.abc-defg.iso.crdownload', 'a.abc-defg.iso'],
]) {
    const tracker = new PartialDownloadTracker(() => 0);
    const partial = tracker.changed(`/tmp/${leaf}`);
    same(partial.start() && partial.complete(100), true, 'read the download partial');
    same(tracker.items([])[0].name, expected, `display name for ${leaf}`);
}

publishToteDownloads('test', []);
const published = [];
setToteDownloadSink((...args) => published.push(args));
publishToteDownloads('test', [raw], actions);
setToteDownloadSink(null);
publishToteDownloads('test', []);
same(published.length, 1, 'sink is a no-op while unset');
same(published[0].slice(0, 2), ['test', [raw]], 'sink receives the snapshot');
same(published[0][2] === actions, true, 'sink receives the action handler');
print('Stash downloads: normalization, snapshots, ordering, limits, statuses and sink PASS');

const second = GLib.USEC_PER_SEC;
let now = 0;
const partials = new PartialDownloadTracker(() => now);
const chromiumPath = '/tmp/Downloads/Plan.pdf.crdownload';
const firefoxPath = '/tmp/Downloads/Photos.zip.part';
const items = (dbus = []) => partials.items(dbus);
const names = (dbus = []) => items(dbus).map(download => download.name);
same(items(), [], 'existing files have no row until a monitor event');
same(partials.nextExpiry(), Infinity, 'no expiry at startup');
same(partials.changed('/tmp/Downloads/Unconfirmed 123.crdownload'), null, 'skip unnamed Chromium downloads');
same(partials.changed('/tmp/Downloads/Plan.pdf.tmp'), null, 'ignore other temporary files');
same(partials.changed('/tmp/Downloads/Plan.pdf'), null, 'final files do not get a progress row');
same(partials.nextExpiry(), Infinity, 'ignored paths need no expiry');
same(isDownloadPlaceholder(0), true, 'skip an empty regular file in Downloads');
same(isDownloadPlaceholder(1), false, 'accept the later nonempty file');

const firstRead = partials.changed(chromiumPath);
same(items(), [], 'wait for metadata before showing a partial');
now = 0.25 * second;
same(partials.changed(chromiumPath), null, 'coalesce events while the read is queued');
same(firstRead.start(), true, 'the first change starts a size read');
now = 1.249 * second;
same(partials.changed(chromiumPath), null, 'coalesce events while the read is in flight');
same(firstRead.complete(12_400_000), true, 'publish the size read from metadata');
const [partial] = items();
same(partial, item({id: partial.id, name: 'Plan.pdf', path: '/tmp/Downloads/Plan.pdf',
    received: 12_400_000, total: 0, origin: '', partialSuffix: '.crdownload'}), 'fallback row fields');
same(downloadStatus(partial), `${size(12_400_000)} · Downloading`, 'fallback row status');
same(partials.changed(chromiumPath), null, 'throttle from the actual read start even after it completes');
const fallbackStore = new DownloadStore();
fallbackStore.setSource(PARTIAL_DOWNLOAD_SOURCE, items());
same(fallbackStore.items()[0].key, 'partial', 'use the internal partial source');
same(fallbackStore.summary(), {count: 1, fraction: null}, 'fallback progress is indeterminate');
same([...fallbackStore.hiddenUris()], [uri(partial.path)], 'hide a recent at the destination while downloading');

now = 1.25 * second;
same(items()[0].received, 12_400_000, 'the size stays unchanged until the trailing read');
same(partials.nextRead(), now, 'events during an in-flight read schedule one trailing read');
const [[readPath, nextRead]] = [...partials.dueReads()];
same(readPath, chromiumPath, 'only the changed partial is due');
same(nextRead.start(), true, 'read again one second later without another monitor event');
same(nextRead.complete(13_400_000), true, 'grow the partial');
same(items().map(({id, received}) => [id, received]), [[partial.id, 13_400_000]], 'updates keep the same row');
same(partials.nextRead(), Infinity, 'no polling after a trailing read');
now = 1.75 * second;
same(partials.changed(chromiumPath), null, 'a throttled change still counts as activity');
same([...partials.dueReads()], [], 'the throttled read cannot run early');
const otherRead = partials.changed(firefoxPath);
same(otherRead.start(), true, 'the throttle is per file');
same(otherRead.complete(0), true, 'a zero-byte partial is already in progress');
same(items().map(({name, received}) => [name, received]), [['Plan.pdf', 13_400_000], ['Photos.zip', 0]],
    'both suffixes produce rows');

const brave = item({partialSuffix: '.crdownload', name: 'Some other file'});
const firefox = item({partialSuffix: '.part', state: 'paused'});
same(names([brave]), ['Photos.zip'], 'an active D-Bus item hides its suffix regardless of filename');
same(names([firefox]), ['Plan.pdf'], 'a paused D-Bus item also hides its suffix');
same(names([brave, firefox]), [], 'multiple D-Bus sources can cover both suffixes');
same(names([{...brave, state: 'done'}, {...firefox, state: 'failed'}, item()]), ['Plan.pdf', 'Photos.zip'],
    'terminal items and items without a suffix do not hide partials');
now = 2 * second;
same(partials.changed(firefoxPath), null, 'Firefox size reads use the same throttle');
now = 2.75 * second;
const coveredRead = partials.changed(firefoxPath);
same(coveredRead.start(), true, 'covered partials still read on monitor events');
same(coveredRead.complete(25), true, 'remember covered partial progress');
same(items().at(-1).received, 25, 'clearing a D-Bus source restores the latest monitored size');

same(partials.nextExpiry(), 61.75 * second, 'schedule only the nearest deadline, including throttled activity');
now = 61.75 * second - 1;
partials.expire();
same(names(), ['Plan.pdf', 'Photos.zip'], 'keep partial rows for the whole 60 seconds');
now++;
partials.expire();
same(names(), ['Photos.zip'], 'expire only the oldest row at 60 seconds');
same(partials.nextExpiry(), 62.75 * second, 'the next deadline belongs to the remaining row');
now = 62.75 * second;
partials.expire();
same(items(), [], 'expire the final row');
same(partials.nextExpiry(), Infinity, 'no expiry source needed after the last row');
now++;
const revived = partials.changed(chromiumPath);
same(revived.start() && revived.complete(15_000_000), true, 'a change after expiry brings the row back');
same(names(), ['Plan.pdf'], 'the revived partial is visible');
same(partials.changed(chromiumPath), null, 'a new event schedules a trailing read after revival');
same(partials.remove(chromiumPath)?.item.path, partial.path, 'renaming to the final name removes the partial');
same(partials.nextRead(), Infinity, 'removal cancels a pending trailing read');
same(partials.changed(partial.path), null, 'the renamed file has no fallback row');
same(names(), [], 'removal is immediate');

const deletedBeforeRead = partials.changed(firefoxPath);
partials.remove(firefoxPath);
same(deletedBeforeRead.start(), false, 'skip queued reads for deleted files');
const deletedInFlight = partials.changed(firefoxPath);
same(deletedInFlight.start(), true, 'start a new read when the filename reappears');
partials.remove(firefoxPath);
const replacement = partials.changed(firefoxPath);
same(replacement.start() && replacement.complete(45), true, 'a replacement gets its own size read');
same(deletedInFlight.complete(123), false, 'a deleted file cannot return from a stale query');
same(items().map(download => download.received), [45], 'stale reads cannot update a replacement');
now += second;
const unavailable = partials.changed(firefoxPath);
same(unavailable.start(), true, 'read again after another change');
same(unavailable.complete(null), false, 'a failed query leaves the last size in place');
same(items().map(download => download.received), [45], 'keep the partial until removal or expiry');

for (let index = 0; index < 7; index++)
    fallbackStore.setSource(`source${index}`, [raw]);
fallbackStore.setSource('rejected-empty', []);
same(fallbackStore.items().some(({key}) => key === 'partial'), true, 'an empty snapshot keeps the fallback slot');
same(fallbackStore.setSource('eighth', [raw]), true, 'the fallback does not take a slot from existing publishers');
same(fallbackStore.setSource(PARTIAL_DOWNLOAD_SOURCE, items()), false, 'keep the eight-source limit');
fallbackStore.removeSource('eighth');
same(fallbackStore.setSource(PARTIAL_DOWNLOAD_SOURCE, items()), true, 'fallback can use a free slot again');
print('Stash partials: monitor events, throttling, expiry, dedupe and placeholders PASS');

{
    const featureFile = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().resolve_relative_path('features/tote.js');
    const source = new TextDecoder().decode(featureFile.load_contents(null)[1]);
    const methods = ['_sourceDirectories', '_sourceChildrenChanged', '_watchSources', '_watchSource', '_sourceChanged',
        '_acceptable', '_renamePin']
        .map(name => source.match(new RegExp(`^    ${name}\\([^\\n]*\\n[\\s\\S]*?^    \\}`, 'mu'))[0]);
    const home = Gio.File.new_for_path('/tmp/Stash Home');
    const downloads = home.get_child('Custom Downloads');
    const swoopShare = downloads.get_child('Swoop Share');
    let configured = downloads.get_path();
    const glib = {UserDirectory: GLib.UserDirectory, build_filenamev: GLib.build_filenamev,
        get_home_dir: () => home.get_path(),
        get_user_special_dir: directory => directory === GLib.UserDirectory.DIRECTORY_DOWNLOAD ? configured : null};
    const directories = new Set([home.get_uri(), downloads.get_uri()]);
    const scans = [];
    const recent = [];
    const feature = {
        ...new Function('GLib', 'Gio', 'partialDownloadSuffix', `return {${methods.join(',\n')}};`)(glib, Gio, partialDownloadSuffix),
        _monitors: new Map(), _pinRequests: new Map(), _pinOrder: new Map(), _metadataRequests: new Map(), _records: new Map(),
        _pinned: [], _recent: [],
        _query(file, done) {
            done(directories.has(file.get_uri()) ? {get_file_type: () => Gio.FileType.DIRECTORY} : null);
        },
        _watch(file, changed) {
            const uri = file.get_uri();
            if (this._monitors.has(uri))
                return false;
            this._monitors.set(uri, {changed, monitor: {disconnect() {}, cancel() {}}, id: 1});
            return true;
        },
        _scan: ({file}) => scans.push(file.get_path()),
        _add(file, type) {
            if (!directories.has(file.get_uri()))
                recent.push([file.get_path(), type]);
        },
        _partialDownloadChanged() {}, _discardAdd() {}, _remove() {}, _validate() {}, _save() {},
    };
    const emit = (dir, file, event, other = null) => feature._monitors.get(dir.get_uri()).changed(file, other, event);
    const {CREATED, DELETED, RENAMED, MOVED_IN, MOVED_OUT} = Gio.FileMonitorEvent;
    feature._sources = feature._sourceDirectories();
    same(feature._sources.map(({file, type}) => [file.get_path(), type]),
        [[downloads.get_path(), 'download'], [swoopShare.get_path(), 'download']], 'use the configured download directory');
    configured = null;
    const fallback = home.get_child('Downloads').get_child('Swoop Share').get_path();
    same(feature._sourceDirectories()[1].file.get_path(), fallback, 'use the default when no download directory is configured');
    configured = home.get_path();
    same(feature._sourceDirectories()[1].file.get_path(), fallback, 'use the default when XDG disables Downloads');

    feature._watchSources();
    same(scans, [downloads.get_path()], 'only Downloads is available on startup');
    const browserFile = downloads.get_child('Browser.pdf');
    emit(downloads, browserFile, CREATED);
    directories.add(swoopShare.get_uri());
    emit(downloads, swoopShare, CREATED);
    same(scans, [downloads.get_path(), swoopShare.get_path()], 'attach and scan when Swoop Share appears');
    const shareFile = swoopShare.get_child('Photo.jpg');
    emit(swoopShare, swoopShare.get_child('.Photo.jpg.test.andromeda-part'), RENAMED, shareFile);
    same(recent, [[browserFile.get_path(), 'download'], [shareFile.get_path(), 'download']],
        'add finished files from both folders as recent downloads');
    const nested = swoopShare.get_child('Nested');
    directories.add(nested.get_uri());
    emit(swoopShare, nested, CREATED);
    same(feature._monitors.has(nested.get_uri()), false, 'do not watch received subfolders');

    directories.delete(swoopShare.get_uri());
    emit(downloads, swoopShare, MOVED_OUT);
    same(feature._monitors.has(swoopShare.get_uri()), false, 'detach from the old Swoop Share folder');
    directories.add(swoopShare.get_uri());
    emit(downloads, swoopShare, MOVED_IN);
    same(scans.slice(2), [swoopShare.get_path()], 'watch Swoop Share again when restored');

    directories.delete(downloads.get_uri());
    directories.delete(swoopShare.get_uri());
    emit(home, downloads, DELETED);
    same([...feature._monitors.keys()], [home.get_uri()], 'detach both monitors when Downloads is removed');
    directories.add(downloads.get_uri());
    directories.add(swoopShare.get_uri());
    emit(home, downloads, CREATED);
    same(scans.slice(3), [downloads.get_path(), swoopShare.get_path()], 'reattach both when Downloads is recreated');
}
print('Stash recent downloads watch the Swoop Share folder PASS');

{
    const featureFile = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().resolve_relative_path('features/tote.js');
    const source = new TextDecoder().decode(featureFile.load_contents(null)[1]);
    const scheduler = source.match(/^    _schedulePartialUpdate\(\) \{[\s\S]*?^    \}/mu)[0];
    const status = source.match(/^    _syncDownloadStatus\(row, item\) \{[\s\S]*?^    \}/mu)[0];
    const rowKey = item => item.order;
    const rateKey = item => item.path + item.partialSuffix;
    let time = 0;
    let serial = 0;
    const timers = new Map();
    const glib = {
        get_monotonic_time: () => time,
        timeout_add(_priority, delay, callback) {
            timers.set(++serial, {delay, callback});
            return serial;
        },
        source_remove: id => timers.delete(id),
    };
    const methods = new Function('GLib', 'Gio', 'PARTIAL_DOWNLOAD_SOURCE', 'downloadRowKey', 'downloadRateKey',
        'tracksDownloadRate', 'downloadStatus', 'Pango', `return {${scheduler}, ${status}};`)(
        glib, Gio, PARTIAL_DOWNLOAD_SOURCE, rowKey, rateKey, () => true, downloadStatus, {EllipsizeMode: {}});
    const tracker = new PartialDownloadTracker(() => time);
    const rates = new DownloadRates(() => time / 1000);
    const store = new DownloadStore();
    const record = received => {
        const read = tracker.changed(chromiumPath);
        same(read.start() && read.complete(received), true, 'fixture records a monitor size read');
        rates.sample(chromiumPath, received);
        store.setSource(PARTIAL_DOWNLOAD_SOURCE, tracker.items([]));
    };
    record(1000);
    time = 2 * second;
    record(3000);
    const [download] = store.items();
    const row = {_tote: {status: {clutter_text: {set() {}}}}};
    const feature = {...methods, _partialDownloads: tracker, _downloadRates: rates, _downloads: store,
        _partialUpdate: Infinity, _partialUpdateId: 0, _rows: new Map([[rowKey(download), row]])};
    feature._syncDownloadStatus(row, download);
    same(row._tote.status.text, `${size(3000)} · ${size(1000)}/s`, 'the partial row initially shows its speed');
    feature._schedulePartialUpdate();
    const [id, timer] = [...timers.entries()][0];
    same([timers.size, timer.delay], [1, 5000], 'the existing timeout wakes at the rate deadline');
    time += timer.delay * 1000;
    timers.delete(id);
    timer.callback();
    same(row._tote.status.text, `${size(3000)} · Downloading`, 'the timeout updates the same row without a file read');
    same([...timers.values()].map(({delay}) => delay), [55_000], 'after the stall, only row expiry remains');
}
print('Stash partial stall timeout refreshes the existing row without rereading the file PASS');
