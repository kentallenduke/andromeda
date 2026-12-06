// No display or real settings: gjs -m tools/tips-usage-test.js
import {markUsed} from '../lib/tipsUsage.js';

const assert = (value, message) => { if (!value) throw new Error(message); };
let used = ['previous-tip'];
let writes = 0;
const settings = {
    get_strv(key) {
        assert(key === 'tips-used', `Unexpected read: ${key}`);
        return used;
    },
    set_strv(key, value) {
        assert(key === 'tips-used', `Unexpected write: ${key}`);
        used = value;
        writes++;
    },
};

markUsed(settings, 'previous-tip');
assert(writes === 0, 'An existing tip must cause no writes');
markUsed(settings, 'glint');
assert(writes === 1 && used.join() === 'previous-tip,glint', 'A new tip must append exactly once');
markUsed(settings, 'glint');
assert(writes === 1, 'Marking a tip again must cause no writes');
print('PASS: markUsed appends a new tip once and leaves existing tips alone');
