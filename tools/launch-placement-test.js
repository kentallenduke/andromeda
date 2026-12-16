import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {setImmediate as flush} from 'node:timers/promises';
import {URL} from 'node:url';

import {launchPlacement, readWindowSizes, rememberWindowSize} from '../lib/launchPlacement.js';

const area = {x: 100, y: 40, width: 1200, height: 800};
const center = {x: 320, y: 180, width: 760, height: 520};
const size = (width, height, maximized = false) => ({width, height, maximized});
assert.deepEqual(launchPlacement(area), center);
assert.deepEqual(launchPlacement(area, size(441, 351)), {x: 480, y: 265, width: 441, height: 351});
assert.deepEqual(launchPlacement(area, size(1500, 111)), {x: 100, y: 385, width: 1200, height: 111});
assert.deepEqual(launchPlacement(area, size(1, 1, true)), area);
assert.deepEqual(launchPlacement(area, size(1200, 640), {autoMaximize: true}),
    {x: 100, y: 120, width: 1200, height: 640}, 'exactly 80% is not maximized');
assert.deepEqual(launchPlacement(area, size(1200, 641), {autoMaximize: true}), area);
assert.deepEqual(launchPlacement(area, size(1200, 641)).height, 641);
const large = {x: -2560, y: 0, width: 2560, height: 1600};
assert.deepEqual(launchPlacement(large, null, {scale: 2}), {x: -2040, y: 280, width: 1520, height: 1040});
assert.equal(launchPlacement(large, center, {scale: 2}).width, 760, 'remembered frames are stage px');

const cascade = (...windows) => launchPlacement(area, null, {windows});
const at = (x, y) => ({...center, x, y});
assert.deepEqual(cascade(at(370, 230), center), at(420, 280), 'distance sort before the cascade');
assert.deepEqual(cascade(at(334, 166)), at(384, 216), 'use the actual nearby corner');
assert.deepEqual(cascade(at(335, 180), at(320, 195)), center, 'strict fuzz on both axes');
assert.deepEqual(cascade(center, at(370, 230), at(420, 280), at(370, 180)), at(420, 230),
    'overflow restarts the search one column along');
assert.deepEqual(launchPlacement(area, null, {windows: [center], center: false}), center);
assert.deepEqual(launchPlacement(area, null, {windows: [{...center, width: 700, x: 380}], rtl: true}),
    at(270, 230), 'RTL follows the right edge');
const tight = {x: 0, y: 0, width: 860, height: 550};
assert.deepEqual(launchPlacement(tight, null, {windows: [at(50, 15)]}), at(50, 15), 'no space for a second column');

for (const damaged of ['', '{', 'null', 'false', '[{"width":2}]', '{"x":null}'])
    assert.equal(readWindowSizes(damaged).size, 0);
const sizes = readWindowSizes(JSON.stringify({valid: size(150, 300), bad: {}, corrupt: size(-3, 4)}));
assert.equal(sizes.size, 1);
for (const invalid of [null, undefined, {}, size(0, 200), size(1.2, 50), size(1, Infinity),
    size(100, -1), size(100, '1'), size(1, 2, 'yes')])
    assert.equal(rememberWindowSize(sizes, 'valid', invalid), false);
for (const id of [null, 1, '', '  '])
    assert.equal(rememberWindowSize(sizes, id, size(5, 5)), false);
assert.deepEqual(sizes.get('valid'), size(150, 300));
for (let i = 1; i <= 199; i++)
    rememberWindowSize(sizes, `app${i}`, size(i, 2));
rememberWindowSize(sizes, 'valid', size(160, 310, true));
rememberWindowSize(sizes, 'new', size(1, 2));
assert.equal(sizes.size, 200);
assert(!sizes.has('app1'));
assert.deepEqual(sizes.get('valid'), size(160, 310, true));
const disk = JSON.stringify({stale: size(1, 2), ...Object.fromEntries(sizes)});
assert.deepEqual(readWindowSizes(disk), sizes);

// Drive the actual async store with a late read and a blocked first write.
{
    const source = readFileSync(new URL('../lib/windowSizeStore.js', import.meta.url), 'utf8')
        .replace(/^import .*;\n/gm, '').replace('export class', 'class');
    const timers = new Map();
    let id = 0, loaded, written, reads = 0;
    const writes = [];
    const GLib = {get_user_state_dir: () => '/state', Bytes: class { constructor(bytes) { this.bytes = bytes; } },
        timeout_add(_priority, delay, callback) { timers.set(++id, callback); return id; },
        source_remove(handle) { assert(timers.delete(handle)); }};
    const fire = () => {
        assert.equal(timers.size, 1);
        const callback = timers.get(id);
        timers.delete(id);
        callback();
    };
    const Gio = {FileCreateFlags: {}, File: {new_for_path(path) {
        assert.equal(path, '/state/andromeda/window-sizes.json');
        return {get_parent() {}};
    }}};
    const io = (_file, method, _finish, data) => new Promise(resolve => {
        if (method === 'load_contents_async') {
            reads++;
            loaded = resolve;
        } else {
            assert.equal(method, 'replace_contents_bytes_async');
            writes.push(JSON.parse(new TextDecoder().decode(data.bytes)));
            written = resolve;
        }
    });
    const Store = new Function('Gio', 'GLib', 'Meta', 'io', 'ensureDirectory', 'readWindowSizes', 'rememberWindowSize',
        source + '\nreturn WindowSizeStore;')(Gio, GLib, {WindowType: {NORMAL: 1}}, io, async () => {},
        readWindowSizes, rememberWindowSize);
    const tracker = {get_window_app: w => ({get_id: () => w.id})};
    const store = new Store(tracker);
    const ready = store.enable();
    const close = (name, width, type = 1, targetStore = store) => {
        const window = {id: name, get_window_type: () => type, get_frame_rect: () => ({width, height: 400}),
            is_maximized: () => true, connectObject(signal, fn) {
                assert.equal(signal, 'unmanaging');
                this.close = fn;
            }, disconnectObject() { delete this.close; }};
        targetStore.watch(window);
        window.close();
        assert(!window.close);
    };
    close('dialog', 10, 2);
    assert.equal(timers.size, 0);
    close('a', 120);
    close('a', 240);
    fire();
    assert.equal(writes.length, 0);
    await flush();
    loaded([true, new TextEncoder().encode(JSON.stringify({a: size(5, 6), b: size(10, 15)}))]);
    await ready;
    await flush();
    assert.deepEqual(writes, [{b: size(10, 15), a: size(240, 400, true)}]);
    close('c', 200);
    fire();
    assert.equal(writes.length, 1);
    written();
    await flush();
    assert.deepEqual(writes[1].c, size(200, 400, true));
    close('d', 240);
    store.disable();
    assert.equal(timers.size, 0);
    assert.equal(store._timer, 0);
    assert.equal(writes.length, 2, 'disable queues the save behind the active write');
    const next = new Store(tracker);
    const nextReady = next.enable();
    close('d', 480, 1, next);
    fire();
    await flush();
    assert.equal(reads, 1, 'the new taskbar waits for the final save');
    written();
    await flush();
    assert.deepEqual(writes[2], {...writes[1], d: size(240, 400, true)});
    assert.equal(reads, 1);
    written();
    await flush();
    assert.equal(reads, 2);
    loaded([true, new TextEncoder().encode(JSON.stringify(writes[2]))]);
    await nextReady;
    await flush();
    assert.deepEqual(next.get('d'), size(480, 400, true));
    assert.deepEqual(writes[3], {...writes[2], d: size(480, 400, true)});
    written();
    await flush();
    close('e', 320, 1, next);
    next.disable();
    assert.equal(timers.size, 0);
    assert.equal(writes.length, 4, 'an idle store still flushes asynchronously');
    await flush();
    assert.deepEqual(writes[4], {...writes[3], e: size(320, 400, true)});
    written();
}

console.log('Launch placement, size validation, eviction and debounced persistence PASS');
