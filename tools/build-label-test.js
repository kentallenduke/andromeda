import {buildLabelText} from '../lib/buildLabel.js';

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

const nightly = 'nightly-12112026';
assert(buildLabelText(nightly, '44894b126172902f3b8daf4a2741eb0e42d914e3') ===
    'Andromeda Nightly 12112026 · 44894b126', 'Nightly shows the date and nine commit characters');
assert(buildLabelText(nightly, null) === 'Andromeda Nightly 12112026', 'Nightly can omit the commit');
for (const version of ['1.0', '1.0.1', '1.0 Beta 11', 'Public Beta 1', '1.0 nightly-12112026', 'nightly-', undefined]) {
    assert(buildLabelText(version, 'd8861cc2e55113f0972c08e3b190e1dc1fe4594f') === null,
        `${version} has no build label`);
}
print('Build label checks passed');
