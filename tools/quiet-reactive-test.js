// Display-free: node tools/quiet-reactive-test.js
/* global require, __dirname */
const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');

const source = fs.readFileSync(path.join(__dirname, '../lib/quietReactive.js'), 'utf8');
const calls = [];
const failure = new Error('setter failed');
let reactive = false;
const actor = {
    get reactive() { return reactive; },
    set reactive(value) {
        calls.push(['set', value]);
        if (!value)
            throw failure;
        reactive = value;
    },
};
function record(name, target, match) {
    assert.equal(target, actor);
    assert.deepEqual(match, {signalId: 'notify', detail: 'reactive'});
    calls.push(name);
    return 0;
}
const GObject = {
    signal_handlers_block_matched: (target, match) => record('block', target, match),
    signal_handlers_unblock_matched: (target, match) => record('unblock', target, match),
};
const setReactiveQuiet = new Function('GObject', source.replace(/^import .*\n/m, '').replace('export ', 'return '))(GObject);

setReactiveQuiet(actor, true);
assert.deepEqual(calls.splice(0), ['block', ['set', true], 'unblock']);
assert.equal(actor.reactive, true);

assert.throws(() => setReactiveQuiet(actor, false), error => error === failure);
assert.deepEqual(calls.splice(0), ['block', ['set', false], 'unblock']);
assert.equal(actor.reactive, true);

setReactiveQuiet(actor, true);
assert.deepEqual(calls, []);
console.log('Quiet reactive: block/set/unblock, throwing setter cleanup, and unchanged value PASS');
