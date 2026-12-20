// No display or settings: gjs -m tools/local-model-hardware-test.js
import {canRunLocalModel, enoughMemory, keepAlive, modelFits} from '../lib/localModelHardware.js';
import {parseMemTotalKb} from '../lib/systemInfo.js';

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

const GIB = 1024 ** 2;
assert(!enoughMemory(7.6 * GIB), 'an 8 GB computer is refused');
assert(!enoughMemory(11.7 * GIB), 'a 12 GB computer is refused');
assert(enoughMemory(13.5 * GIB), 'a 16 GB computer whose graphics keep 2 GB is allowed');
assert(enoughMemory(parseMemTotalKb('MemTotal:       15922024 kB\n')), 'a 16 GB laptop is allowed');
assert(enoughMemory(parseMemTotalKb('')), 'an unreadable amount does not refuse');
assert(typeof canRunLocalModel() === 'boolean', 'this computer gives an answer');
assert(canRunLocalModel('https://models.example'), 'a remote server uses its own memory');

for (const [options, fits, message] of [
    [{loaded: true, availableKb: 0}, true, 'loaded models need no headroom'],
    [{size: 4 * 1024 * GIB, availableKb: 6 * GIB}, false, 'known sizes include loading overhead'],
    [{size: 4 * 1024 * GIB, availableKb: 7 * GIB}, true, 'known sizes can fit with overhead'],
    [{availableKb: 4 * GIB}, false, 'unknown sizes need 5 GiB'],
    [{availableKb: 5 * GIB}, true, 'default headroom is inclusive'],
    [{availableKb: 2 * GIB, vramFree: 3 * 1024 * GIB}, true, 'free graphics memory counts'],
    [{availableKb: 3 * GIB, nvidia: true}, true, 'NVIDIA uses a 3 GiB fallback'],
    [{availableKb: 2 * GIB, nvidia: true}, false, 'NVIDIA still needs some headroom'],
    [{availableKb: null}, true, 'unreadable available memory never refuses'],
])
    assert(modelFits(options) === fits, message);

assert(keepAlive(15 * GIB) === '2m' && keepAlive(24 * GIB) === '5m' && keepAlive(null) === '5m', 'smaller computers free the model sooner');

print('PASS: installed and available memory limits for local models');
