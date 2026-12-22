import {updateNotice, updateNoticeBody} from '../lib/updateNotice.js';

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

const commit = '1a2b3c4d5' + 'a'.repeat(31);
const previous = '1a2b3c4d5' + 'b'.repeat(31);
const build = `1.0 Beta 7.1 ${commit}`;
const previousBuild = `1.0 Beta 7.1 ${previous}`;
const cases = [
    ['1.0 Beta 7', '', 'finished', false, false, 'Missing running version'],
    ['', '', 'new', false, false, 'Missing running and saved versions'],
    ['1.0 Beta 7', '1.0 Beta 7', 'finished', false, false, 'Same checkout version'],
    [build, build, 'finished', false, false, 'Same build'],
    [previousBuild, build, 'finished', false, true, 'A public build updated under the same name stays quiet'],
    [`Public Beta 1 ${previous}`, `Public Beta ${commit}`, 'finished', false, true,
        'The Public Beta rename stays quiet'],
    ['Public Beta 1', `Public Beta ${commit}`, 'finished', true, true,
        'The Public Beta rename still notifies when the saved build has no commit'],
    [`Public Beta ${previous}`, `Public Beta 1 ${commit}`, 'finished', true, true,
        'Reverting the Public Beta rename notifies'],
    [`Public Beta 2 ${previous}`, `Public Beta ${commit}`, 'finished', true, true,
        'Other public name changes notify'],
    [`nightly-12212026 ${previous}`, `nightly-12212026 ${commit}`, 'finished', true, true,
        'A Dev nightly updated under the same name notifies'],
    ['1.0 Beta 7.1', build, 'finished', true, true, 'Migrate a saved bare version once'],
    ['', '1.0 Beta 7', 'new', false, true, 'Fresh install before setup'],
    ['', '1.0 Beta 7', 'ready', false, true, 'Fresh install during setup'],
    ['', build, 'ready', false, true, 'Fresh packaged install during setup'],
    ['', '1.0 Beta 7', 'finished', true, true, 'Existing account with no saved version'],
    ['1.0 Beta 7', '1.0 Beta 7.1', 'finished', true, true, 'Upgrade'],
    ['1.0 Beta 7.1', '1.0 Beta 7', 'finished', true, true, 'Downgrade'],
    ['dev-1', 'dev-2', 'ready', true, true, 'Development version change during setup'],
];
for (const [lastBuild, runningBuild, setupStage, notify, remember, label] of cases) {
    const decision = updateNotice(lastBuild, runningBuild, setupStage);
    assert(decision.notify === notify && decision.remember === remember, label);
}

const releases = [
    {version: '1.0 Beta 7.1.1', items: [{title: "Andromeda's sound files"}]},
    {version: '1.0 Beta 7.1', items: [{title: 'Swoop Share has its own folder'},
        {title: 'Touchpad scrolling follows your fingers'}, {title: 'Scroll bars show how much there is to scroll'}]},
];
assert(updateNoticeBody(previousBuild, '1.0 Beta 7.1.1', commit, releases) ===
    "1.0 Beta 7.1.1 · Andromeda's sound files",
    'One item uses its title verbatim');
assert(updateNoticeBody('1.0 Beta 7', '1.0 Beta 7.1', null, releases) ===
    '1.0 Beta 7.1 · Swoop Share has its own folder, and 2 more',
    'Several items use the matching version and count the remaining items');
assert(updateNoticeBody(previousBuild, '1.0 Beta 7', commit, releases) === 'Now on 1.0 Beta 7',
    'Unlisted version uses the fallback');
assert(updateNoticeBody(previousBuild, '1.0 Beta 7.1', commit, releases) === '1.0 Beta 7.1 · 1a2b3c4d5',
    'A changed commit uses nine characters in place of the existing notes');
assert(updateNoticeBody('1.0 Beta 7.1', '1.0 Beta 7.1', commit, releases) === '1.0 Beta 7.1 · 1a2b3c4d5',
    'Migrating a bare version also shows the commit');
assert(updateNoticeBody(`1.0 Beta 7 ${'b'.repeat(64)}`, '1.0 Beta 7', commit, releases) === '1.0 Beta 7 · 1a2b3c4d5',
    'A saved 64-character commit is recognized even without notes for the version');
print('Update notice checks passed');
