import {updateNotice, updateNoticeBody} from '../lib/updateNotice.js';

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

const cases = [
    ['1.0 Beta 7', '', 'finished', false, false, 'Missing running version'],
    ['', '', 'new', false, false, 'Missing running and saved versions'],
    ['1.0 Beta 7', '1.0 Beta 7', 'finished', false, false, 'Same version'],
    ['', '1.0 Beta 7', 'new', false, true, 'Fresh install before setup'],
    ['', '1.0 Beta 7', 'ready', false, true, 'Fresh install during setup'],
    ['', '1.0 Beta 7', 'finished', true, true, 'Existing account with no saved version'],
    ['1.0 Beta 7', '1.0 Beta 7.1', 'finished', true, true, 'Upgrade'],
    ['1.0 Beta 7.1', '1.0 Beta 7', 'finished', true, true, 'Downgrade'],
    ['dev-1', 'dev-2', 'ready', true, true, 'Development version change during setup'],
];
for (const [lastVersion, runningVersion, setupStage, notify, remember, label] of cases) {
    const decision = updateNotice(lastVersion, runningVersion, setupStage);
    assert(decision.notify === notify && decision.remember === remember, label);
}

const releases = [
    {version: '1.0 Beta 7.1.1', items: [{title: "Andromeda's sound files"}]},
    {version: '1.0 Beta 7.1', items: [{title: 'Swoop Share has its own folder'},
        {title: 'Touchpad scrolling follows your fingers'}, {title: 'Scroll bars show how much there is to scroll'}]},
];
assert(updateNoticeBody('1.0 Beta 7.1.1', releases) === "1.0 Beta 7.1.1 · Andromeda's sound files",
    'One item uses its title verbatim');
assert(updateNoticeBody('1.0 Beta 7.1', releases) === '1.0 Beta 7.1 · Swoop Share has its own folder, and 2 more',
    'Several items use the matching version and count the remaining items');
assert(updateNoticeBody('1.0 Beta 7', releases) === 'Now on 1.0 Beta 7', 'Unlisted version uses the fallback');
print('Update notice checks passed');
