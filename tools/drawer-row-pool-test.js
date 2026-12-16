// No display, Shell or D-Bus: node tools/drawer-row-pool-test.js
/* global require */
const assert = require('assert/strict');
const {DrawerRowPool} = require('../lib/drawerRowPool.js');

const pool = new DrawerRowPool();
for (const key of ['applications:x', 'andromeda-settings:x', 'quick-settings:x', 'windows:1',
    'launch:x', 'web', 'web-query', 'web-header', 'web-prompt'])
    assert(pool.accepts(key), key);
for (const key of ['dictionary', 'web-suggestion:hello', 'web-more', 'org.gnome.Settings.desktop:network',
    'org.gnome.Nautilus.desktop:file'])
    assert(!pool.accepts(key), key);

const destroyed = [];
const row = id => ({destroy() { destroyed.push(id); }});
for (let i = 0; i < 64; i++)
    pool.park(`applications:${i}`, row(i));
const first = pool.take('applications:0');
assert(!pool.has('applications:0'));
pool.park('applications:0', first);
pool.park('web', row('web'));
assert.equal(pool.size, 64);
assert.equal(pool.get('applications:0'), first);
assert.deepEqual(destroyed, [1]);
for (const id of [1, 2])
    pool.park(`windows:${id}`, {...row(`window ${id}`), _drawerIdentity: id});
pool.purge(id => id === 2);
assert(pool.has('windows:1') && !pool.has('windows:2'));
assert.deepEqual(destroyed, [1, 2, 3, 'window 2']);
pool.purge();
assert.equal(pool.size, 0);
assert.equal(new Set(destroyed).size, 67);
assert.equal(destroyed.length, 67);
console.log('drawer row pool: eligibility, LRU, closed windows and disposal PASS');
