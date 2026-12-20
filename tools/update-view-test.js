import {updateAboutRows, updateChipView} from '../lib/updateView.js';

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

const running = 'e'.repeat(40);
const target = 'e34283c19' + '0'.repeat(31);
const state = {phase: 'available', percent: 0, target, installed: running, changes: ['Smooth wheel scrolling'],
    moreChanges: 6, ancestor: true, channel: 'stable', step: null, error: null, checked: '2026-11-29T10:00:00Z',
    targetDate: '2026-11-29T08:00:00Z', logTail: [], buildDuration: null, failedAt: null};
const settings = {versionName: '1.0 Beta', now: Date.parse('2026-11-29T10:05:00Z'), logPath: '/state/update.log'};
const chip = (overrides = {}, options = {}, build = running) => updateChipView({...state, ...overrides}, running, build, options);
const about = (overrides = {}, options = {}, build = running) =>
    updateAboutRows({...state, ...overrides}, running, build, {...settings, channelChoice: true, ...options});
const labels = actions => actions.map(action => action.label).join('|');

const layered = about({}, {reason: 'layered'});
assert(layered.length === 1 && layered[0].kind === 'status' && !layered[0].actions &&
    layered[0].title === 'To update Andromeda, run the installer again and restart your computer.',
'Layered packages only offer the installer and restart instruction');

const cases = [
    ['idle', 0, '', '', '', null, '', 'Andromeda is up to date'],
    ['available', 0, 'Update Andromeda', 'Update available', '7 changes: Smooth wheel scrolling, and 6 more.', null,
        "What's New|Later|Update", 'Update available'],
    ['downloading', 4, 'Updating 4%', 'Updating Andromeda', 'Downloading', 0.04, 'Details|Cancel', 'Updating Andromeda'],
    ['building', 62, 'Updating 62%', 'Updating Andromeda', 'Building · about 2 minutes left', 0.62,
        'Details|Cancel', 'Updating Andromeda'],
    ['installing', 95, 'Updating 95%', 'Installing', '', null, 'Details', 'Updating Andromeda'],
    ['ready-to-install', 90, 'Install', 'Ready to install', 'Enter your password to finish the update.', null,
        'Later|Install', 'Ready to install'],
    ['installed', 100, 'Log out to finish', 'Update installed',
        'Log out and back in to start the new version. Save your work first.', null, 'Later|Log Out', 'Update installed'],
    ['failed', 70, 'Update failed', 'Update failed', "The build failed. Your installed version wasn't changed.", null,
        'Dismiss|Details|Try Again', 'The build failed'],
];
for (const [phase, percent, label, title, body, progress, actions, aboutTitle] of cases) {
    const overrides = {phase, percent, buildDuration: 300};
    const build = phase === 'installed' ? target : running;
    const view = chip(overrides, {}, build);
    assert(view.chip.visible === Boolean(label) && view.chip.label === label, `Chip label for ${phase}`);
    assert(Boolean(view.card) === Boolean(title), `Card visibility for ${phase}`);
    if (view.card) {
        assert(view.card.title === title && view.card.body === body, `Card copy for ${phase}`);
        assert(view.card.progress === progress && labels(view.card.actions) === actions, `Progress and actions for ${phase}`);
    }
    const rows = about(overrides, {}, build);
    assert(rows[0].title === aboutTitle, `About title for ${phase}`);
    const channel = rows.find(({id}) => id === 'update-channel');
    assert(channel?.sensitive === !['downloading', 'building', 'installing'].includes(phase),
        `The channel row is present and has the expected sensitivity during ${phase}`);
    if (['downloading', 'building', 'installing', 'failed', 'ready-to-install'].includes(phase)) {
        assert(chip(overrides, {}, target).chip.label === label, `Disk commit change preserves the ${phase} chip`);
        assert(about(overrides, {}, target)[0].title === aboutTitle, `Disk commit change preserves the ${phase} rows`);
    }
}

assert(!chip({}, {laterTarget: target}).chip.visible, 'Later hides the matching available target');
assert(chip({target: 'c'.repeat(40)}, {laterTarget: target}).chip.visible, 'Later allows a new target');
assert(chip({phase: 'ready-to-install'}, {laterTarget: target}).chip.visible, 'Later suppression only applies to available');
assert(about({}, {laterTarget: target})[0].title === 'Update available', 'About still shows a deferred update');
assert(chip().card.actions[0].id === 'whats-new', 'The available update links to What’s new in Tips');
assert(chip({phase: 'building', percent: 62}).card.actions[0].id === 'about', 'Update progress details still link to About');

const pendingBuild = 'b'.repeat(40);
assert(chip({installed: pendingBuild}, {}, pendingBuild).chip.label === 'Update Andromeda' &&
    about({installed: pendingBuild}, {}, pendingBuild)[0].title === 'Update available',
    'A newer update is offered while the installed build waits for logout');
const deferred = chip({installed: pendingBuild}, {laterTarget: target}, pendingBuild);
assert(deferred.chip.label === 'Log out to finish' && labels(deferred.card.actions) === 'Later|Log Out',
    'Deferring a newer update restores the pending logout chip and card');
assert(chip({}, {}, target).chip.label === 'Log out to finish' && about({}, {}, target)[0].title === 'Update installed',
    'An available target that matches the disk commit is already installed');

const installed = about({phase: 'installed'}, {}, target)[0];
assert(labels(installed.actions) === 'Log Out|Check Now' && installed.busy === false,
    'The installed status offers Log Out and Check Now');
assert(about({phase: 'installed'}, {checking: true}, target)[0].busy === true,
    'Checking while an installed update waits for logout shows the spinner');
assert(chip({phase: 'idle'}, {laterTarget: target}, target).chip.label === 'Log out to finish', 'Derives logout from disk');
assert(chip({phase: 'installed'}, {laterTarget: target}, target).chip.visible, 'Installed stays visible after Later');
assert(!chip({phase: 'installed'}).chip.visible, 'New session ignores the old installed record');
assert(chip({phase: 'installed'}, {}, null).chip.visible, 'An installed record is used without a readable disk commit');
assert(about({phase: 'installed'})[0].title === 'Andromeda is up to date', 'Next sign-in shows the up-to-date row');
assert(about({phase: 'idle'}, {installedVersionName: '1.1 Beta'}, target).find(({id}) => id === 'installed').subtitle ===
    '1.1 Beta · e34283c19',
    'About shows the disk version and nine commit characters');

const switched = chip({ancestor: false});
assert(switched.card.body === 'Switch to e34283c19' && switched.card.actions.at(-1).label === 'Switch to e34283c19',
    'A non-ancestor prompts Switch to the target hash');
assert(about({ancestor: false})[0].actions[0].label === 'Switch', 'About uses the shorter Switch label');

for (const [phase, percent] of [['downloading', 2], ['building', 62], ['installing', 99]]) {
    const {chip: view, card} = chip({phase, percent});
    assert(view.widthReserve === 'Updating 100%' && view.icon === 'spinner' &&
        view.accessibleName === `Andromeda updating, ${percent} percent`, `Width and accessible progress for ${phase}`);
    if (phase === 'building')
        assert(card.body === 'Building', 'No ETA without a successful build duration');
}
assert(chip().chip.widthReserve === '', 'No progress width on the Update chip');
const failedAt = '2026-11-29T10:05:04Z';
const dismissed = {dismissedFailure: {target, failedAt}};
const failed = {phase: 'failed', failedAt, step: 'build'};
assert(!chip(failed, dismissed).chip.visible && about(failed)[0].title === 'The build failed',
    'Dismiss hides the failed chip while About keeps the log and retry action');
assert(!chip({...failed, checked: '2026-11-29T10:06:00Z', checkError: 'github-auth'}, dismissed).chip.visible,
    'A later check can report an auth error without restoring the dismissed failure');
assert(chip({...failed, failedAt: '2026-11-29T10:07:00Z'}, dismissed).chip.visible,
    'Another failure for the same target gets a chip');
assert(about({phase: 'idle'}, {checking: true})[0].busy, 'Check Now can show a spinner');
assert(about({phase: 'idle'})[0].subtitle === '1.0 Beta · Public beta · checked 5 minutes ago', 'R1 checked time');
assert(about({phase: 'idle'})[1].options.map(({label}) => label).join('|') === 'Public beta', 'R1 offers only Public beta');
for (const failure of [{error: 'network'}, {checkError: 'check-failed'}]) {
    const [status] = about({phase: 'idle', ...failure}, {now: Date.parse(state.checked)});
    assert(status.title === 'Could not check for updates.' && labels(status.actions) === 'Check Now' &&
        status.subtitle === '1.0 Beta · Public beta', 'Idle check errors keep Check Now and omit the success timestamp');
}
assert(!updateAboutRows({...state, phase: 'idle'}, running, running, {...settings, channel: 'branch', devAccess: true})
    .some(({id}) => id === 'update-channel' || id === 'update-branch'), 'Rev 11 hides the channel and branch while Dev is the only channel');
const developerRows = about({phase: 'idle'}, {channel: 'branch', branch: 'next', devAccess: true});
assert(developerRows[1].options.map(({label}) => label).join('|') === 'Public beta|Dev' && developerRows[2].value === 'next',
    'R1 exposes the Dev option and entry with access');
const savedDevRows = about({phase: 'idle'}, {channel: 'branch', devAccess: false});
assert(savedDevRows[1].options.map(({label}) => label).join('|') === 'Public beta|Dev' &&
    savedDevRows[1].value === 'branch' && !savedDevRows.some(({id}) => id === 'update-branch'),
'R1 keeps the saved Dev choice during access failure so Public beta can be chosen');
for (const phase of ['available', 'ready-to-install']) {
    const rows = about({phase, channel: 'branch', branch: 'next'}, {branch: 'next', devAccess: true});
    assert(rows.slice(1).map(({id}) => id).join('|') === 'changes|update-channel|update-branch' && rows[3].value === 'next',
        `The channel and Dev branch follow What's new during ${phase}`);
}
for (const phase of ['available', 'ready-to-install', 'failed']) {
    const offer = {phase, channel: 'branch', branch: 'master'};
    assert(chip(offer, {channel: 'branch', branch: 'master'}).chip.visible, `The chip shows a matching ${phase} offer`);
    for (const source of [{channel: 'stable'}, {channel: 'branch', branch: 'next'}]) {
        const rows = about(offer, {...source, checking: true, devAccess: true});
        assert(rows[0].busy && labels(rows[0].actions) === 'Check Now' && !rows.some(({id}) => id === 'changes') &&
            !chip(offer, source).chip.visible, `About and the chip hide a mismatched ${phase} offer`);
    }
    assert(!chip({...offer, branch: undefined}, {channel: 'branch'}).chip.visible,
        `A legacy Dev ${phase} offer with an unknown branch is hidden`);
}
assert(chip({phase: 'building', channel: 'branch', branch: 'master'}, {channel: 'stable'}).chip.label === 'Updating 0%' &&
    chip({channel: 'branch', branch: 'master'}, {channel: 'stable'}, pendingBuild).chip.label === 'Log out to finish',
'Hiding stale offers preserves running jobs and the disk-based logout prompt');
assert(about()[0].subtitle === '7 changes · Public beta · published 2 hours ago' && about()[1].more === 'and 6 more' &&
    about()[1].monospace.endsWith(' · Public beta channel'), 'R2 publication time and folded list');
const ready = about({phase: 'ready-to-install'});
assert(ready[0].subtitle === about()[0].subtitle && ready[0].actions[0].id === 'install' && ready[1].id === 'changes',
    'Ready to install preserves the R2 publication and change details');
for (const [phase, command, label] of [['available', 'start', 'Update'], ['ready-to-install', 'install', 'Install'],
    ['failed', 'start', 'Try Again']]) {
    assert(chip({phase}).card.actions.find(({id}) => id === command).target === target &&
        about({phase})[0].actions.find(({id}) => id === command).target === target,
    `${label} carries the commit that was shown on both surfaces`);
}
for (const phase of ['available', 'ready-to-install']) {
    assert(about({phase})[0].actions.some(({id}) => id === 'check'), `Check Now stays visible during ${phase}`);
    assert(about({phase}, {checking: true})[0].busy, `Checking in ${phase} shows the spinner`);
}
const installing = about({phase: 'installing', percent: 95, buildDuration: 300, logTail: ['1', '2', '3', '4']});
assert(!installing[0].actions.length && installing[1].value === 0.95 &&
    installing[2].steps[1].duration === 300 && installing[2].steps[2].status === 'active' &&
    installing[3].lines.join() === '2,3,4', 'R3 install step, known duration and recent log');
const download = {start: '2026-11-29T10:02:00Z', end: '2026-11-29T10:02:05Z'};
const build = {start: download.end, end: '2026-11-29T10:04:30Z'};
const install = {start: build.end, end: null};
assert(about({phase: 'downloading', steps: {download: {...download, end: null}}})[2].steps[0].duration === 180,
    'R3 shows elapsed time during Download');
const buildingSteps = about({phase: 'building', steps: {download, build: {...build, end: null}}})[2].steps;
assert(buildingSteps[0].duration === 5 && buildingSteps[1].duration === 175 && buildingSteps[2].duration === null,
    'R3 shows the download duration and elapsed time during Build');
const installingSteps = about({phase: 'installing', buildDuration: 300, steps: {download, build, install}})[2].steps;
assert(installingSteps[1].duration === 145 && installingSteps[2].duration === 30,
    'R3 uses this run’s completed build duration and updates elapsed time during Install');
assert(!about({phase: 'building'})[0].actions.some(({id}) => id === 'check'), 'Running jobs do not offer Check Now');
assert(about({phase: 'failed', step: 'download'})[0].title === 'The download failed' &&
    about({phase: 'failed', step: 'install'}).find(({id}) => id === 'full-log').value === settings.logPath,
    'R5 step copy and full log path');
assert(about({phase: 'failed', step: 'install', error: 'install-mismatch'})[0].subtitle ===
    "The installed version doesn't match the update.", 'R5 describes a build-info mismatch');
assert(about({...failed, channel: 'branch', branch: 'master', checkError: 'github-auth'})[0].id === 'github-auth',
    'Failed Branch jobs retain the latest auth warning');
const auth = about({phase: 'idle', channel: 'branch', branch: 'master', error: 'github-auth'})[0];
assert(auth.title === 'Dev needs this PC signed in to GitHub.' &&
    auth.subtitle === 'Run gh auth login in a terminal, then Check Now.' && auth.value === 'gh auth login',
    'R6 follows the selected Branch channel and offers the sign-in instructions');
assert(about({phase: 'idle', channel: 'branch', branch: 'master', error: 'github-auth'}, {channel: 'stable'})[0].id === 'update-status',
    'R6 stays hidden when Stable is selected');
for (const reason of ['checkout', 'atomic', 'installer'])
    assert(about({}, {reason}).length === 1 && about({}, {reason})[0].id === 'updates-unavailable', `Gate row for ${reason}`);
print('Update view checks passed');
