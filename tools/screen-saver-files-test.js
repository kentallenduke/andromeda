import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Soup from 'gi://Soup?version=3.0';

import {removeTree} from '../lib/ownedFiles.js';

const ENABLED = 'screen-saver-enabled';
const DOWNLOAD = 'screen-saver-download';
const BASE = 'https://github.com/kentallenduke/andromeda/releases/download/screen-saver-scenes-2/';
const encoder = new TextEncoder();
const bytes = text => encoder.encode(text);
const checksum = data => GLib.compute_checksum_for_data(GLib.ChecksumType.SHA256, data);
const body = bytes('a fixture picture');
const tmp = GLib.dir_make_tmp('andromeda-saver-files-XXXXXX');
const root = Gio.File.new_for_path(tmp);
const dataDir = root.get_child('user-data');
const manifestFile = root.resolve_relative_path('extension/data/screen-saver/scenes.json');
const downloads = new Set();

function assert(test, message) {
    if (!test)
        throw new Error(message);
}

function equal(actual, expected, message) {
    assert(JSON.stringify(actual) === JSON.stringify(expected),
        `${message}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

function sleep(ms) {
    return new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
        resolve();
        return GLib.SOURCE_REMOVE;
    }));
}

async function until(predicate, message) {
    const deadline = GLib.get_monotonic_time() + 2 * GLib.USEC_PER_SEC;
    while (!predicate()) {
        assert(GLib.get_monotonic_time() < deadline, message);
        await sleep(5);
    }
}

function put(file, data) {
    try {
        file.get_parent().make_directory_with_parents(null);
    } catch (error) {
        if (!error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.EXISTS))
            throw error;
    }
    GLib.file_set_contents(file.get_path(), data);
}

function read(file) {
    return new TextDecoder().decode(file.load_contents(null)[1]);
}

function entry(name, data = body) {
    return {name, size: data.length, sha256: checksum(data)};
}

function manifest(files, base = BASE) {
    put(manifestFile, bytes(JSON.stringify({version: 2, base, files})));
}

function response(data = body, status = 200, fields = {}) {
    const headers = new Soup.MessageHeaders(Soup.MessageHeadersType.RESPONSE);
    for (const [name, value] of Object.entries(fields))
        headers.append(name, value);
    const stream = Gio.MemoryInputStream.new_from_bytes(new GLib.Bytes(data));
    return {stream, status, headers};
}

function monitor({online = true, metered = false} = {}) {
    let id = 0;
    const signals = new Map();
    return {
        get_network_available: () => online,
        get_network_metered: () => metered,
        connect(signal, callback) {
            equal(signal, 'network-changed', 'network signal');
            signals.set(++id, callback);
            return id;
        },
        disconnect(signal) {
            assert(signals.delete(signal), 'disconnect the installed signal');
        },
        get listeners() { return signals.size; },
        change(available, cost = metered) {
            online = available;
            metered = cost;
            for (const [, callback] of [...signals])
                callback();
        },
    };
}

// Stalls on the next read after an optional prefix.
function stalledBody(prefix = new Uint8Array()) {
    const result = response();
    let reading;
    const blocked = new Promise(resolve => {
        reading = resolve;
    });
    let closed = false;
    let reads = 0;
    result.stream = {
        read_bytes_async(_size, _priority, cancellable, callback) {
            if (++reads === 1 && prefix.length) {
                Promise.resolve().then(() => callback(null, new GLib.Bytes(prefix)));
                return;
            }
            const id = cancellable.connect(() => Promise.resolve().then(() => {
                cancellable.disconnect(id);
                callback(null, null);
            }));
            reading();
        },
        read_bytes_finish(result) {
            if (!result)
                throw new Error('canceled by downloader');
            return result;
        },
        close_async(_priority, cancellable, callback) {
            equal(cancellable, null, 'cleanup closes an interrupted stream with a fresh token');
            closed = true;
            Promise.resolve().then(() => callback(null, true));
        },
        close_finish: result => result,
    };
    return {result, blocked, isClosed: () => closed};
}

try {
    GLib.setenv('XDG_DATA_HOME', dataDir.get_path(), true);
    equal(GLib.get_user_data_dir(), dataDir.get_path(), 'fixture must isolate XDG data');
    manifestFile.get_parent().make_directory_with_parents(null);
    // Import the real module through a fixture extension root with its own manifest.
    const module = root.resolve_relative_path('extension/lib');
    module.make_symbolic_link(Gio.File.new_for_uri(import.meta.url).get_parent().get_parent()
        .get_child('lib').get_path(), null);
    const {SceneDownload, scenePath, sceneReady, verify, removeScenes} =
        await import(module.resolve_relative_path('screenSaver/sceneFiles.js').get_uri());
    const set = Gio.File.new_for_path(scenePath('moon.jpg')).get_parent();
    const pictures = set.get_parent();
    const final = name => set.get_child(name);
    const part = name => final(`${name}.part`);
    const moon = entry('moon.jpg');
    const never = () => { throw new Error('unexpected network request'); };

    function download(transport = never, {net = monitor(), now = Date.now, stallTimeout = 30_000,
        enabled = true, scene = 'sky', retryDelay = 15} = {}) {
        let status = '';
        const reports = [], reportTimes = [], calls = [], writes = [];
        const settings = {
            get_boolean(key) {
                equal(key, ENABLED, 'enabled key');
                return enabled;
            },
            get_string(key) {
                if (key === 'screen-saver-scene')
                    return scene;
                equal(key, DOWNLOAD, 'state key');
                return status;
            },
            set_string(key, value) {
                equal(key, DOWNLOAD, 'state key');
                assert(value !== status, 'skip redundant settings writes');
                writes.push(value);
                status = value;
            },
        };
        const instance = new SceneDownload({settings, changed: report => {
            reports.push(report);
            reportTimes.push(GLib.get_monotonic_time());
        }, now,
            network: () => net, stallTimeout, retryDelay, request: (session, message, cancellable) => {
                assert(!session.has_feature(Soup.CookieJar.$gtype) && !session.has_feature(Soup.Cache.$gtype),
                    'Soup has no cookie jar or cache');
                assert(message.get_flags() & Soup.MessageFlags.NO_REDIRECT, 'Soup does not follow redirects');
                const address = message.get_uri().to_string();
                const headers = message.get_request_headers();
                equal(headers.get_one('Accept-Encoding'), 'identity', 'ranges use raw representation bytes');
                calls.push([address, headers.get_one('Range')]);
                return transport(calls.at(-1), cancellable);
            }});
        downloads.add(instance);
        return {
            instance, calls, reports, reportTimes, writes, choose: name => { scene = name; },
            async run(state, userAsked = true) {
                await instance.start({userAsked});
                await until(() => reports.at(-1)?.state === state,
                    `expected ${state} after ${JSON.stringify(calls)}, got ${JSON.stringify(reports)}`);
            },
            status: () => status,
        };
    }

    const missing = download();
    await missing.run('error');
    equal(missing.calls, [], 'missing manifest avoids transport');
    assert(!sceneReady('sky'), 'missing manifest clears picture readiness');
    for (const name of ['prism', 'overlap', 'photos', 'drift', 'clothesline'])
        assert(sceneReady(name), `${name} needs no downloads`);
    for (const name of ['../moon.jpg', 'elsewhere/moon.jpg', 'moon..jpg', '.verified.json']) {
        manifest([entry(name)]);
        const invalid = download();
        await invalid.run('error');
        equal(invalid.calls, [], 'unsafe manifest name avoids transport');
        equal(scenePath(name), null, 'unsafe scene path is refused');
    }
    manifest([moon, moon]);
    await download().run('error');
    manifest([moon], BASE.replace('https:', 'http:'));
    const insecure = download();
    await insecure.run('error');
    equal(insecure.calls, [], 'HTTP manifest address is refused');
    manifest([moon]);

    equal(set.get_basename(), '2', 'set 2 cache');
    const old = pictures.resolve_relative_path('0/old.jpg');
    const future = pictures.resolve_relative_path('3/future.jpg');
    const other = pictures.resolve_relative_path('0.bak/keep.jpg');
    const outside = root.get_child('outside.jpg');
    for (const file of [old, future, other, outside])
        put(file, body);
    pictures.get_child('00').make_symbolic_link(root.get_path(), null);
    pictures.resolve_relative_path('0/link').make_symbolic_link(root.get_path(), null);
    const full = download(() => {
        assert(old.query_exists(null), 'old set survives until the new set is complete');
        return response();
    }, {scene: 'prism'});
    await full.instance.start();
    await full.instance.start({userAsked: true});
    equal([full.calls, full.reports], [[], []], 'Prism skips automatic and requested downloads');
    full.choose('sky');
    await full.run('ready');
    equal(full.calls, [[`${BASE}moon.jpg`, null]], 'full request');
    equal(full.status(), 'ready', 'mirror ready in settings');
    equal(read(final('moon.jpg')), read(outside), 'published download');
    assert(sceneReady('sky') && !sceneReady('seashore'), 'the moon is enough for Sky');
    assert(!old.query_exists(null) && future.query_exists(null) && other.query_exists(null) && outside.query_exists(null),
        'only an older numeric folder is removed and symlinks are not traversed');
    pictures.get_child('0').make_symbolic_link(root.get_path(), null);
    await verify(null);
    assert(sceneReady('sky'), 'public verification recognizes the downloaded file');

    const original = final('moon.jpg').query_info('time::modified,time::modified-usec', 0, null);
    put(final('moon.jpg'), new Uint8Array(body.length).fill(42));
    const restoreTime = Gio.FileInfo.new();
    restoreTime.set_attribute_uint64('time::modified', original.get_attribute_uint64('time::modified'));
    restoreTime.set_attribute_uint32('time::modified-usec', original.get_attribute_uint32('time::modified-usec'));
    final('moon.jpg').set_attributes_from_info(restoreTime, 0, null);
    await verify(null);
    assert(sceneReady('sky'), 'matching mtime and size reuse the persisted verification');
    final('moon.jpg').set_attribute_uint64('time::modified',
        original.get_attribute_uint64('time::modified') + 2, 0, null);
    await verify(null);
    assert(!sceneReady('sky'), 'changed mtime makes verification hash again');
    final('moon.jpg').delete(null);

    const previous = pictures.get_child('1');
    put(previous.get_child('moon.jpg'), body);
    put(previous.get_child('jupiter.jpg'), new Uint8Array(body.length).fill(42));
    previous.get_child('galaxy.jpg').make_symbolic_link(outside.get_path(), null);
    manifest([moon, entry('jupiter.jpg'), entry('galaxy.jpg')]);
    const offline = download(never, {net: monitor({online: false})});
    await offline.run('error');
    equal(offline.calls, [], 'offline migration makes no requests');
    assert(sceneReady('sky') && !sceneReady('jupiter') && previous.query_exists(null),
        'offline migration verifies matching files and keeps set 1');
    assert(!final('galaxy.jpg').query_exists(null), 'migration skips a symlink to matching content');
    const upgrade = download(() => response());
    await upgrade.run('ready');
    equal(upgrade.calls, [[`${BASE}jupiter.jpg`, null], [`${BASE}galaxy.jpg`, null]], 'only changed and linked files are fetched');
    assert(!previous.query_exists(null) && outside.query_exists(null), 'cleanup removes set 1 after completion');
    for (const name of ['moon.jpg', 'jupiter.jpg', 'galaxy.jpg'])
        final(name).delete(null);

    manifest([moon, entry('jupiter.jpg')]);
    const dropped = download(() => {
        dropped.choose('prism');
        return response();
    });
    await dropped.run('error');
    equal(dropped.calls.length, 1, 'leaving the picture scenes stops before the next file');
    await dropped.instance.cancel();
    dropped.choose('sky');
    dropped.calls.length = 0;
    const resumed = dropped.instance.start({userAsked: true});
    await resumed;
    equal(dropped.calls.length, 1, 'a canceled download starts again for a picture scene');
    await dropped.instance.cancel();
    for (const name of ['moon.jpg', 'jupiter.jpg']) {
        if (final(name).query_exists(null))
            final(name).delete(null);
    }

    const large = new Uint8Array(160_000).map((_, index) => index % 251);
    manifest([entry('preview-clothesline.webm'), entry('jupiter.jpg', large)]);
    const optional = download(([address]) => address.endsWith('jupiter.jpg') ? response(large) : response(bytes(''), 404));
    await optional.run('error');
    equal(optional.calls, [[`${BASE}jupiter.jpg`, null], [`${BASE}preview-clothesline.webm`, null]],
        'required pictures download before optional clips');
    assert(sceneReady('jupiter') && sceneReady('clothesline'), 'a failed preview leaves full scenes usable');
    equal(checksum(final('jupiter.jpg').load_contents(null)[1]), checksum(large), 'full download across multiple chunks');
    final('jupiter.jpg').delete(null);
    manifest([moon]);

    for (const [name, status, rangeStart, expectedRanges] of [
        ['206 appends', 206, 4, ['bytes=4-']],
        ['200 replaces', 200, 0, ['bytes=4-']],
        ['416 restarts', 416, 0, ['bytes=4-', null]],
        ['incorrect 206 restarts', 206, 3, ['bytes=4-', null]],
    ]) {
        put(part('moon.jpg'), body.slice(0, 4));
        const resumed = download(([, range]) => {
            if (!range || status === 200)
                return response();
            if (status === 206) {
                return response(body.slice(rangeStart), 206,
                    {'Content-Range': `bytes ${rangeStart}-${body.length - 1}/${body.length}`});
            }
            return response(bytes(''), status);
        });
        await resumed.run('ready');
        equal(resumed.calls.map(([, range]) => range), expectedRanges, name);
        equal(read(final('moon.jpg')), read(outside), name);
        final('moon.jpg').delete(null);
    }

    put(part('moon.jpg'), new Uint8Array(body.length + 1));
    const oversizedPart = download(() => response());
    await oversizedPart.run('ready');
    equal(oversizedPart.calls.map(([, range]) => range), [null], 'oversized partial starts at zero');
    final('moon.jpg').delete(null);

    const oversized = download(() => response(new Uint8Array(body.length + 1)));
    await oversized.run('error');
    equal(oversized.calls.length, 2, 'one new attempt after a wrong size');
    assert(!part('moon.jpg').query_exists(null) && !final('moon.jpg').query_exists(null), 'oversized response is discarded');
    const wrongNetwork = monitor();
    const wrong = download(() => response(new Uint8Array(body.length)), {net: wrongNetwork});
    await wrong.run('error');
    equal(wrong.calls.length, 1, 'wrong hash needs another user request or sign-in');
    equal(wrongNetwork.listeners, 0, 'integrity errors do not listen for retry');
    await wrong.instance.start();
    equal(wrong.calls.length, 1, 'same session does not automatically restart after a hash failure');
    assert(!part('moon.jpg').query_exists(null) && !sceneReady('sky'), 'wrong hash is discarded');

    const redirected = download(([address]) => address.startsWith(BASE)
        ? response(bytes(''), 302, {Location: 'https://release-assets.githubusercontent.com/file'})
        : response());
    await redirected.run('ready');
    equal(redirected.calls.map(([address]) => address),
        [`${BASE}moon.jpg`, 'https://release-assets.githubusercontent.com/file'], 'allowed release redirect');
    final('moon.jpg').delete(null);
    for (const Location of ['https://githubusercontent.com.evil.invalid/file',
        'https://notgithubusercontent.com/file', 'http://github.com/file']) {
        const reject = download(() => response(bytes(''), 302, {Location}));
        await reject.run('error');
        equal(reject.calls, [[`${BASE}moon.jpg`, null]], 'refuse redirect before sending');
    }

    const stall = stalledBody(body.slice(0, 4));
    const network = monitor();
    let first = true;
    const retry = download(([, range]) => {
        if (first) {
            first = false;
            return stall.result;
        }
        equal(range, 'bytes=4-', 'network retry resumes the saved prefix');
        return response();
    }, {net: network, stallTimeout: 350});
    await retry.run('error');
    assert(stall.isClosed() && part('moon.jpg').query_exists(null), 'stall closes the stream and keeps partial data');
    equal(retry.calls.length, 1, 'stall waits for a network change');
    network.change(false);
    network.change(true);
    await until(() => retry.status() === 'ready', 'retry when the network comes back');
    equal(network.listeners, 0, 'successful retry disconnects the network signal');
    assert(retry.writes.some(text => text.startsWith('downloading ')), 'mirror download progress in settings');
    assert(retry.reportTimes.every((time, index, times) => index === 0 || time - times[index - 1] >= 240_000),
        'throttle state callbacks to about four per second');
    final('moon.jpg').delete(null);

    const metered = download(() => response(), {net: monitor({metered: true})});
    await metered.run('idle', false);
    equal(metered.calls, [], 'automatic start stays off a metered connection');
    await metered.run('ready', true);
    equal(metered.calls.length, 1, 'switch and Try again may use metered connections');
    final('moon.jpg').delete(null);
    // Turning the switch on starts the automatic check, and the request follows at once.
    const asked = download(() => response(), {net: monitor({metered: true})});
    void asked.instance.start();
    await asked.run('ready', true);
    equal(asked.calls.length, 1, 'a request during the automatic check still downloads on a metered connection');
    final('moon.jpg').delete(null);

    const today = 100 * 24 * 60 * 60 * 1000;
    await download(() => response(), {now: () => today}).run('ready', false);
    final('moon.jpg').delete(null);
    const limited = download(never, {now: () => today + 60_000});
    await limited.run('error', false);
    equal(limited.calls, [], 'a new downloader observes the saved daily limit');
    const requested = download(() => response(), {now: () => today + 60_000});
    await requested.run('ready', true);
    equal(requested.calls.length, 1, 'user request bypasses the daily limit');
    final('moon.jpg').delete(null);
    await download(() => response(), {now: () => today + 24 * 60 * 60 * 1000}).run('ready', false);
    final('moon.jpg').delete(null);

    const stopped = stalledBody(body.slice(0, 4));
    const middle = download(() => stopped.result);
    const working = middle.instance.start({userAsked: true});
    await stopped.blocked;
    await middle.instance.cancel();
    await working;
    assert(stopped.isClosed() && !final('moon.jpg').query_exists(null), 'cancel closes an active transfer');
    equal(read(part('moon.jpg')), 'a fi', 'cancel leaves the prefix for resume');
    part('moon.jpg').delete(null);

    let opened, finish;
    const open = new Promise(resolve => { opened = resolve; });
    const net = monitor();
    const lateResponse = response();
    const late = download((_request, cancellable) => new Promise(resolve => {
        finish = () => {
            assert(cancellable.is_cancelled(), 'destroy cancels the open request');
            resolve(lateResponse);
        };
        opened();
    }), {net});
    const pending = late.instance.start({userAsked: true});
    await open;
    const reports = late.reports.length;
    late.instance.destroy();
    finish();
    await pending;
    await sleep(260);
    assert(lateResponse.stream.is_closed() && !net.listeners && late.reports.length === reports,
        'late response after destroy is closed without publishing');
    const disabled = download(never, {enabled: false});
    await disabled.instance.start({userAsked: true});
    equal(disabled.calls, [], 'never download while switched off');

    const filesByScene = {
        dunes: ['dunes.jpg', 'dunes-map.png', 'moon.jpg', 'dunes-shape.jpg'],
        hills: ['hills.jpg', 'hills-map.png', 'moon.jpg', 'hills-shape.jpg'],
        mountains: ['mountains.jpg', 'mountains-map.png', 'moon.jpg', 'mountains-shape.jpg'],
        seashore: ['seashore.jpg', 'seashore.webm', 'moon.jpg'],
        sky: ['moon.jpg'],
        galaxy: ['galaxy.jpg', 'galaxy-stars.jpg'],
        earth: ['earth-day.jpg', 'earth-night.jpg', 'earth-maps.jpg'],
        jupiter: ['jupiter.jpg'],
    };
    const names = [...new Set(Object.values(filesByScene).flat())];
    manifest([...names, 'preview-clothesline.webm'].map(name => entry(name)));
    for (const name of names)
        put(final(name), body);
    for (const [name, files] of Object.entries(filesByScene)) {
        await verify(null);
        assert(sceneReady(name), `${name} is ready without previews`);
        const file = final(files.at(-1));
        file.delete(null);
        await verify(null);
        assert(!sceneReady(name), `${name} needs ${files.at(-1)}`);
        put(file, body);
    }
    assert(pictures.get_child('0').query_info('standard::type', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null)
        .get_file_type() === Gio.FileType.SYMBOLIC_LINK, 'older-set cleanup skips numeric symlinks');

    final('moon.jpg').delete(null);
    final('moon.jpg').make_symbolic_link(outside.get_path(), null);
    await verify(null);
    assert(!sceneReady('sky'), 'verification ignores a linked picture');
    part('moon.jpg').make_symbolic_link(outside.get_path(), null);
    manifest([moon]);
    await download(() => response()).run('ready');
    assert(!final('moon.jpg').query_info('standard::is-symlink', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null)
        .get_is_symlink(), 'a download replaces the link itself');
    await removeScenes();
    assert(!pictures.query_exists(null) && outside.query_exists(null) && !sceneReady('sky'),
        'uninstall removes the tree and keeps linked targets');
    pictures.make_symbolic_link(root.get_path(), null);
    const linkedRoot = download();
    await linkedRoot.run('error');
    equal(linkedRoot.calls, [], 'a linked screen saver directory is refused');
    await removeScenes();
    assert(!pictures.query_exists(null) && outside.query_exists(null), 'uninstall only unlinks a linked root');
    print('PASS: screen saver files, streaming and resume, retry policy, verification, readiness and safe removal');
} finally {
    await Promise.all([...downloads].map(download => download.destroy()));
    await removeTree(root, root.get_parent().get_path());
}
