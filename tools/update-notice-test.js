import {updateNotice, updateNoticeBody} from '../lib/updateNotice.js';

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

const commit = '1a2b3c4d5' + 'a'.repeat(31);
const previous = '1a2b3c4d5' + 'b'.repeat(31);
const build = `1.0 Beta 7.1 ${commit}`;
const previousBuild = `1.0 Beta 7.1 ${previous}`;
const publicBuild = `Public Beta ${commit}`;
const previousPublicBuild = `Public Beta ${previous}`;
const previousBeta1Build = `Public Beta 1 ${previous}`;
const nightlyVersion = 'nightly-12212026';
const nightlyBuild = `${nightlyVersion} ${commit}`;
const previousNightlyBuild = `${nightlyVersion} ${previous}`;
const cases = [
    ['1.0 Beta 7', '', 'finished', false, false, 'Missing running version'],
    ['', '', 'new', false, false, 'Missing running and saved versions'],
    ['1.0 Beta 7', '1.0 Beta 7', 'finished', false, false, 'Same checkout version'],
    [build, build, 'finished', false, false, 'Same build'],
    [previousBeta1Build, publicBuild, 'finished', false, true, 'The Public Beta rename stays quiet at the same release'],
    ['Public Beta 1', publicBuild, 'finished', false, true, 'The Public Beta rename also stays quiet from a bare version'],
    [previousPublicBuild, `Public Beta 1 ${commit}`, 'finished', true, true,
        'Reverting the Public Beta rename notifies'],
    [`Public Beta 2 ${previous}`, publicBuild, 'finished', true, true,
        'Other public name changes notify'],
    [previousNightlyBuild, nightlyBuild, 'finished', true, true, 'A new nightly commit notifies at the same release'],
    [nightlyVersion, nightlyBuild, 'finished', true, true, 'Migrate a saved bare nightly version once'],
    ['', publicBuild, 'new', false, true, 'Fresh install before setup'],
    ['', '1.0 Beta 7', 'ready', false, true, 'Fresh install during setup'],
    ['', build, 'ready', false, true, 'Fresh packaged install during setup'],
    ['', '1.0 Beta 7', 'finished', true, true, 'Existing account with no saved version'],
    ['1.0 Beta 7', '1.0 Beta 7.1', 'finished', true, true, 'Upgrade'],
    ['1.0 Beta 7.1', '1.0 Beta 7', 'finished', true, true, 'Downgrade'],
    ['dev-1', 'dev-2', 'ready', true, true, 'Development version change during setup'],
];
for (const [lastBuild, runningBuild, setupStage, notify, remember, label] of cases) {
    const decision = updateNotice(lastBuild, runningBuild, setupStage, lastBuild ? 73 : 0, 73);
    assert(decision.notify === notify && decision.remember === remember && !decision.featureUpdate, label);
}

const releaseCases = [
    [previousPublicBuild, publicBuild, 72, 73, true, 'A higher public release under the same name is a feature update'],
    [previousPublicBuild, publicBuild, 0, 73, true, 'A public update with no saved release number is a feature update'],
    [previousPublicBuild, publicBuild, 73, 73, false, 'A public build at the same release number stays quiet'],
    [previousPublicBuild, publicBuild, 73, 72, false, 'A public build at a lower release number stays quiet'],
    [previousBeta1Build, publicBuild, 72, 73, true, 'The Public Beta rename at a higher release is a feature update'],
    ['Public Beta', 'Public Beta', 72, 73, true, 'A higher public release also notifies without commit information'],
    [nightlyBuild, nightlyBuild, 0, 73, false, 'An unchanged nightly silently fills in a missing release number'],
];
for (const [lastBuild, runningBuild, lastRelease, runningRelease, featureUpdate, label] of releaseCases) {
    const decision = updateNotice(lastBuild, runningBuild, 'finished', lastRelease, runningRelease);
    assert(decision.notify === featureUpdate && decision.remember && decision.featureUpdate === featureUpdate, label);
}

const releases = [
    {version: 'Public Beta', items: [{title: 'Translate without the browser'}, {title: 'Wikipedia answers for plain names'}]},
    {version: 'Public Beta', items: [{title: 'Apps that need you are easier to spot'}]},
    {version: nightlyVersion, items: [{title: 'Swipe from a definition to Wikipedia'}]},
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
assert(updateNoticeBody(previousPublicBuild, 'Public Beta', commit, releases, true) ===
    'Public Beta · Translate without the browser, and 1 more',
    'A same-name feature update uses the newest matching release notes');
assert(updateNoticeBody(previousNightlyBuild, nightlyVersion, commit, releases) === `${nightlyVersion} · 1a2b3c4d5`,
    'A same-name nightly update uses the commit even when release notes are available');
print('Update notice checks passed');
