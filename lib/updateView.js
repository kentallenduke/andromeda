const DOWNLOAD_ICON = 'folder-download-symbolic';
const LOG_OUT_ICON = 'system-log-out-symbolic';
const ERROR_ICON = 'dialog-error-symbolic';
const SPINNER_ICON = 'spinner';
const INSTALLED_BODY = 'Log out and back in to start the new version. Save your work first.';
const READY_BODY = 'Enter your password to finish the update.';
const FAILED_BODY = "Your installed version wasn't changed.";
const INSTALL_COMMAND = 'curl -fsSL https://raw.githubusercontent.com/kentallenduke/andromeda/stable/install.sh | bash';
const CHANNEL_NAMES = {stable: 'Release', branch: 'Dev'};
// Public Beta 1 staged the Release channel (spec 95 Rev 12); Dev shows only with private-repository access.
export const CHANNEL_CHOICE = true;

export const CHECK_FAILED = 'Could not check for updates.';

const action = (id, label, primary = false, target) => ({id, label, primary, target});
const later = () => action('later', 'Later');
const install = target => action('install', 'Install', true, target);
const logOut = () => action('logout', 'Log Out', true);
const check = () => action('check', 'Check Now');
const retry = target => action('start', 'Try Again', true, target);
const details = () => action('about', 'Details');
const short = commit => commit?.slice(0, 9) ?? '';
const join = (...pieces) => pieces.filter(Boolean).join(' · ');
const quantity = (count, unit) => `${count} ${unit}${count === 1 ? '' : 's'}`;

function phaseOf(state, runningCommit, buildCommit) {
    if (['downloading', 'building', 'installing', 'failed', 'ready-to-install'].includes(state.phase))
        return state.phase;
    if (!runningCommit || !buildCommit)
        return state.phase;
    if (runningCommit !== buildCommit)
        return state.phase === 'available' && state.target !== buildCommit ? 'available' : 'installed';
    // The worker leaves its terminal record on disk across sign-ins.
    return state.phase === 'installed' ? 'idle' : state.phase;
}

function matchesSource(state, channel, branch) {
    return state.channel === channel && (channel !== 'branch' || state.branch === branch);
}

function phaseForSource(state, runningCommit, buildCommit, channel, branch) {
    const staleOffer = ['available', 'ready-to-install', 'failed'].includes(state.phase) &&
        !matchesSource(state, channel, branch);
    return phaseOf(staleOffer ? {...state, phase: 'idle'} : state, runningCommit, buildCommit);
}

function buildStatus(state) {
    if (!state.buildDuration || state.percent >= 90)
        return 'Building';
    // The worker uses 5–90% for Meson.
    const minutes = Math.ceil(state.buildDuration * (90 - state.percent) / 85 / 60);
    return `Building · about ${quantity(minutes, 'minute')} left`;
}

function failureTitle(state) {
    return {download: 'The download failed', install: 'The install failed'}[state.step] ?? 'The build failed';
}

function failureBody(state) {
    return state.error === 'install-mismatch' ? "The installed version doesn't match the update." : FAILED_BODY;
}

function changesSummary(state) {
    const count = quantity(state.changes.length + state.moreChanges, 'change');
    if (!state.changes.length)
        return `${count}.`;
    // A colon keeps the subject's own capitals (names like Phone Link) readable.
    const first = state.changes[0].replace(/[.!?]$/, '');
    const others = state.changes.length + state.moreChanges - 1;
    return others ? `${count}: ${first}, and ${others} more.` : `${count}: ${first}.`;
}

function chipAndCard(icon, label, accessibleName, title, body, actions, progress = null, widthReserve = '') {
    return {
        chip: {visible: true, icon, label, accessibleName, widthReserve},
        card: {meta: 'Andromeda', accessibleName: 'Andromeda update', progressName: 'Andromeda update progress',
            title, body, progress, actions},
    };
}

function installedChipView() {
    return chipAndCard(LOG_OUT_ICON, 'Log out to finish', 'Andromeda update installed, log out to finish',
        'Update installed', INSTALLED_BODY, [later(), logOut()]);
}

function chipPhase(state, runningCommit, buildCommit, channel, branch, laterTarget) {
    const phase = phaseForSource(state, runningCommit, buildCommit, channel, branch);
    if (phase === 'available' && state.target === laterTarget)
        return runningCommit && buildCommit && runningCommit !== buildCommit ? 'installed' : 'idle';
    return phase;
}

export function andromedaUpdatePhase(state, runningCommit, buildCommit, {
    channel = state.channel, branch = 'master', laterTarget = '',
} = {}) {
    const phase = chipPhase(state, runningCommit, buildCommit, channel, branch, laterTarget);
    if (phase === 'installed')
        return phase;
    return ['downloading', 'building', 'installing'].includes(phase) ? 'busy' : 'other';
}

export function updateChipView(state, runningCommit, buildCommit, {
    channel = state.channel, branch = 'master', laterTarget = '', dismissedFailure = null, fedoraReady = false,
} = {}) {
    const phase = chipPhase(state, runningCommit, buildCommit, channel, branch, laterTarget);
    switch (phase) {
    case 'available':
        return chipAndCard(DOWNLOAD_ICON, 'Update Andromeda', 'Andromeda update available', 'Update available',
            state.ancestor ? changesSummary(state) : `Switch to ${short(state.target)}`,
            [action('whats-new', "What's New"), later(),
                action('start', state.ancestor ? 'Update' : `Switch to ${short(state.target)}`, true, state.target)]);
    case 'downloading':
    case 'building':
    case 'installing': {
        const installing = phase === 'installing';
        const body = phase === 'downloading' ? 'Downloading' : buildStatus(state);
        return chipAndCard(SPINNER_ICON, `Updating ${state.percent}%`, `Andromeda updating, ${state.percent} percent`,
            installing ? 'Installing' : 'Updating Andromeda', installing ? '' : body,
            installing ? [details()] : [details(), action('cancel', 'Cancel')],
            installing ? null : state.percent / 100, 'Updating 100%');
    }
    case 'ready-to-install':
        return chipAndCard(DOWNLOAD_ICON, 'Install', 'Andromeda update ready to install', 'Ready to install',
            READY_BODY, [later(), install(state.target)]);
    case 'installed':
        if (!fedoraReady)
            return installedChipView();
        break;
    case 'failed':
        if (dismissedFailure?.target === state.target && dismissedFailure?.failedAt === state.failedAt)
            break;
        return chipAndCard(ERROR_ICON, 'Update failed', 'Andromeda update failed', 'Update failed',
            `${failureTitle(state)}. ${failureBody(state)}`, [action('dismiss', 'Dismiss'), details(), retry(state.target)]);
    }
    return {chip: {visible: false, icon: null, label: '', accessibleName: '', widthReserve: ''}, card: null};
}

function relativeTime(date, now) {
    if (!date || now === null)
        return '';
    const seconds = Math.max(0, Math.floor((now - Date.parse(date)) / 1000));
    for (const [unit, size] of [['day', 86400], ['hour', 3600], ['minute', 60]]) {
        if (seconds >= size)
            return `${quantity(Math.floor(seconds / size), unit)} ago`;
    }
    return 'just now';
}

function changeRow(state, channel) {
    return {id: 'changes', kind: 'expander', title: "What's new", lines: state.changes,
        more: state.moreChanges ? `and ${state.moreChanges} more` : '',
        monospace: join(`${short(state.installed)} → ${short(state.target)}`, `${channel} channel`)};
}

function updateSteps(state, now) {
    const current = ['downloading', 'building', 'installing'].indexOf(state.phase);
    const steps = [['download', 'Download'], ['build', 'Build'], ['install', 'Install'], ['done', 'Done']];
    return steps.map(([id, title], index) => {
        const status = index < current ? 'complete' : index === current ? 'active' : 'pending';
        const timing = state.steps?.[id];
        const end = status === 'complete' && timing?.end ? Date.parse(timing.end) : status === 'active' ? now : null;
        const duration = timing && end !== null ? Math.max(0, (end - Date.parse(timing.start)) / 1000) :
            id === 'build' && status === 'complete' ? state.buildDuration : null;
        return {title, status, subtitle: id === 'install' ? 'Asks for your password' : '', duration};
    });
}

// Status rows have actions, expanders carry lines and optional monospace copy,
// progress is a fraction, and step durations are seconds when available.
export function updateAboutRows(state, runningCommit, buildCommit, {
    channel = state.channel, branch = 'master', autoCheck = true, devAccess = false, checking = false,
    channelChoice = CHANNEL_CHOICE, versionName = '', installedVersionName = versionName, logPath = '', now = null, reason = null,
} = {}) {
    if (reason === 'layered') {
        return [{id: 'updates-unavailable', kind: 'status',
            title: 'To update Andromeda, run the installer again and restart your computer.'}];
    }
    if (reason === 'checkout' || reason === 'atomic') {
        const title = reason === 'checkout' ? 'Updates come from your git checkout' : "Updates aren't available on atomic systems";
        return [{id: 'updates-unavailable', kind: 'status', title}];
    }
    if (reason === 'installer') {
        return [{id: 'updates-unavailable', kind: 'copy', title: 'Run the installer once to turn on updates',
            subtitle: INSTALL_COMMAND, value: INSTALL_COMMAND, actions: [action('copy', 'Copy Command')]}];
    }

    const rows = [];
    const selectedChannel = CHANNEL_NAMES[channel];
    const fetchedChannel = CHANNEL_NAMES[state.channel];
    const matches = matchesSource(state, channel, branch);
    const checkError = matches && (state.checkError ?? state.error);
    const needsAuth = channel === 'branch' && checkError === 'github-auth';
    if (needsAuth) {
        rows.push({id: 'github-auth', kind: 'warning', title: 'Dev needs this PC signed in to GitHub.',
            subtitle: 'Run gh auth login in a terminal, then Check Now.', value: 'gh auth login',
            actions: [action('copy', 'Copy Command')]});
    }

    const phase = phaseForSource(state, runningCommit, buildCommit, channel, branch);
    const status = (title, subtitle, actions, icon = null) =>
        ({id: 'update-status', kind: 'status', title, subtitle, actions, icon});
    switch (phase) {
    case 'idle': {
        const checked = matches && !checkError && relativeTime(state.checked, now);
        const title = checkError ? CHECK_FAILED : 'Andromeda is up to date';
        const subtitle = join(versionName, selectedChannel, checked && `checked ${checked}`);
        rows.push({...status(title, subtitle, [check()], checkError ? ERROR_ICON : null), busy: checking});
        break;
    }
    case 'available':
    case 'ready-to-install': {
        const ready = phase === 'ready-to-install';
        const published = relativeTime(state.targetDate, now);
        const subtitle = join(quantity(state.changes.length + state.moreChanges, 'change'),
            fetchedChannel, published && `published ${published}`);
        const update = ready ? install(state.target) :
            action('start', state.ancestor ? 'Update' : 'Switch', true, state.target);
        rows.push({...status(ready ? 'Ready to install' : 'Update available', subtitle, [update, check()], DOWNLOAD_ICON),
            busy: checking});
        rows.push(changeRow(state, fetchedChannel));
        break;
    }
    case 'downloading':
    case 'building':
    case 'installing':
        rows.push(status('Updating Andromeda', {downloading: 'Downloading', building: buildStatus(state),
            installing: 'Installing'}[phase], phase === 'installing' ? [] : [action('cancel', 'Cancel')]));
        rows.push({id: 'progress', kind: 'progress', value: state.percent / 100});
        rows.push({id: 'steps', kind: 'steps', steps: updateSteps(state, now)});
        rows.push({id: 'details', kind: 'expander', title: 'Show details', lines: state.logTail.slice(-3)});
        break;
    case 'installed':
        rows.push({...status('Update installed', INSTALLED_BODY, [logOut(), check()], LOG_OUT_ICON), busy: checking});
        rows.push({id: 'running', kind: 'status', title: 'Running now', subtitle: join(versionName, short(runningCommit))});
        rows.push({id: 'installed', kind: 'status', title: 'After you log out',
            subtitle: join(installedVersionName, short(buildCommit ?? state.target))});
        break;
    case 'failed':
        rows.push({...status(failureTitle(state), failureBody(state),
            [retry(state.target), ...(needsAuth ? [check()] : [])], ERROR_ICON), busy: checking});
        rows.push({id: 'log-tail', kind: 'log', lines: state.logTail});
        rows.push({id: 'full-log', kind: 'copy', title: 'Copy full log', subtitle: logPath, value: logPath,
            actions: [action('copy-log', 'Copy')]});
        break;
    }
    const sensitive = !['downloading', 'building', 'installing'].includes(phase);
    if (channelChoice) {
        rows.push({id: 'update-channel', kind: 'choice', title: 'Update channel', value: channel, sensitive, options: [
            {id: 'stable', label: CHANNEL_NAMES.stable},
            ...(devAccess || channel === 'branch' ? [{id: 'branch', label: CHANNEL_NAMES.branch}] : []),
        ]});
    }
    if (channelChoice && devAccess && channel === 'branch')
        rows.push({id: 'update-branch', kind: 'entry', title: 'Branch', value: branch, sensitive});
    if (phase === 'idle') {
        rows.push({id: 'update-auto-check', kind: 'switch', title: 'Check for updates automatically',
            subtitle: 'Every hour and when you sign in', value: autoCheck});
    }
    return rows;
}
