export const OS_UPDATES_ENABLED = 'os-updates-enabled';
export const OS_UPDATES_LATER = 'os-updates-later';
export const OS_UPDATES_DISMISSED = 'os-updates-dismissed';
export const OS_UPDATES_SWITCH_SUBTITLE = 'Andromeda updates always show there';

export const OS_UPDATES_PATH = '/org/gnome/Shell/Extensions/Andromeda/OsUpdates';
export const OS_UPDATES_INTERFACE = 'org.gnome.Shell.Extensions.Andromeda.OsUpdates';
export const OS_UPDATES_XML = `<node><interface name="${OS_UPDATES_INTERFACE}">
    <method name="GetState"><arg type="s" direction="out" name="state"/></method>
    <method name="Activate"><arg type="s" direction="in" name="action"/></method>
    <signal name="Changed"/>
</interface></node>`;

export const CHECK_TIMING = {status: 10, firstCheck: 180, interval: 21600, settle: 2, foreignIdle: 60, foreignGrace: 10, packages: 10};
const DAY = 86400;

const DOWNLOAD = 'folder-download-symbolic';
const RESTART = 'system-reboot-symbolic';
const ERROR = 'dialog-error-symbolic';
const action = (id, label, primary = false) => ({id, label, primary});
const later = action('later', 'Later');
const details = action('details', 'Details');
const check = action('check', 'Check Now');
const restart = action('restart', 'Restart', true);
const update = action('start', 'Update', true);
const retry = action('start', 'Try Again', true);
const quantity = (count, noun) => `${count} ${noun}${count === 1 ? '' : 's'}`;
const securityFixes = count => count === 1 ? '1 security fix' : `${count} security fixes`;

export function osNames(name) {
    const full = name || 'System';
    return {full, short: full.replace(/ Linux$/, '')};
}

export function osUpdatesSwitchTitle(name) {
    return `Show ${name} updates in the top bar`;
}

export function updatePillPosition(children, quickSettings, peer, afterPeer) {
    const index = children.indexOf(peer);
    return index < 0 ? Math.max(0, children.indexOf(quickSettings)) : index + Number(afterPeer);
}

export function osUpdateDue({started, attempted, packagesDue = Infinity}, timing = CHECK_TIMING) {
    const scheduled = attempted === null ? started + timing.firstCheck : attempted + timing.interval;
    return Math.min(scheduled, packagesDue);
}

export function osUpdateCanCheck({available, metered, powerSaver, locked}) {
    return available && !metered && !powerSaver && !locked;
}

export function osUpdateSnooze(now) {
    return now + DAY;
}

export function osUpdateSnoozed(now, until) {
    return now < until;
}

export function offlineUpdateKind({status, cmd_line: command, target_releasever: target, system_releasever: system}) {
    if (status === 'transaction-incomplete')
        return 'failed';
    if (status === 'ready' || status === 'download-complete')
        return command === 'dnf5daemon-server' && Boolean(system) && target === system ? 'ready' : 'other';
    return 'idle';
}

export function osUpdateState(state, dismissed = '', dismissedDownload = '') {
    if (state.downloading)
        return {phase: 'downloading'};
    const offline = offlineUpdateKind(state.status);
    const installFailure = offline === 'failed' ? `install:${state.mtime}` : '';
    if (installFailure && installFailure !== dismissed && installFailure !== state.retriedInstall)
        return {phase: 'failed', failure: 'install', key: installFailure};
    if (state.downloadFailure && state.downloadFailure !== dismissed && state.downloadFailure !== dismissedDownload)
        return {phase: 'failed', failure: 'download', key: state.downloadFailure};
    if (offline === 'ready')
        return {phase: 'ready'};
    if (offline !== 'other' && state.count > 0)
        return {phase: 'available'};
    return {phase: 'idle'};
}

export function transactionUpdateCount(transaction) {
    return Array.isArray(transaction?.rpms)
        ? transaction.rpms.filter(item => ['Upgrade', 'Install', 'Downgrade'].includes(item?.action)).length
        : 0;
}

export class DownloadProgress {
    constructor() {
        this._items = new Map();
        this._total = this._done = 0;
        this.percent = 0;
    }

    update(signal, id, value) {
        if (signal === 'download_add_new') {
            const old = this._items.get(id);
            if (old) {
                this._total -= old.size;
                this._done -= old.done;
            }
            const size = Math.max(0, value);
            this._items.set(id, {size, done: 0, complete: false});
            this._total += size;
        } else {
            const item = this._items.get(id);
            if (!item || item.complete)
                return this.percent;
            const completed = signal === 'download_end' && (value === 0 || value === 1);
            const done = completed ? item.size :
                signal === 'download_progress' ? Math.min(item.size, Math.max(0, value)) : item.done;
            this._done += done - item.done;
            item.done = done;
            item.complete = completed;
        }
        if (this._total > 0)
            this.percent = Math.max(this.percent, Math.min(99, Math.floor(100 * this._done / this._total)));
        return this.percent;
    }
}

function failureBody(failure) {
    return failure === 'install' ? "The update didn't finish. You can try again now." :
        "The download didn't finish. You can try again now.";
}

export function osUpdatePillView(state, {names: {full, short}, andromeda = 'other', metered = false,
    software = false, snoozed = false, dismissed = '', formatSize}) {
    const {phase, failure, key} = osUpdateState(state, dismissed, state.dismissedDownload);
    let meta = full;
    const view = (icon, label, accessibleName, title, body, actions, progress = null, widthReserve = '') => ({
        phase, key, chip: {visible: true, icon, label, accessibleName, widthReserve},
        card: {meta, accessibleName: `${short} update`, progressName: `${short} update progress`,
            title, body, actions, progress},
    });
    const detailActions = software ? [details] : [];
    if (!snoozed) {
        switch (phase) {
        case 'available': {
            const updates = quantity(state.count, 'update');
            const fixes = securityFixes(state.security);
            const size = metered ? formatSize(state.size) : '';
            const body = state.security
                ? metered ? `${updates}, including ${fixes}. This connection is metered, and the download is ${size}.`
                    : `${updates}, including ${fixes}.`
                : metered ? `${updates}. This connection is metered, and the download is ${size}.` : `${updates}.`;
            return view(DOWNLOAD, `Update ${short}`, `${short} updates available`, 'Update available', body,
                [...detailActions, later, metered ? action('start', 'Update Anyway', true) : update]);
        }
        case 'downloading':
            if (state.percent === null)
                return view('spinner', 'Downloading', `Downloading ${short} updates`,
                    'Downloading updates', 'You can keep using your computer.', []);
            return view('spinner', `${short} ${state.percent}%`, `Downloading ${short} updates, ${state.percent} percent`,
                'Downloading updates', 'You can keep using your computer.', [], state.percent / 100, `${short} 100%`);
        case 'ready': {
            const combined = andromeda === 'installed';
            const busy = andromeda === 'busy';
            if (combined)
                meta = `${full} and Andromeda`;
            const body = combined ? 'One restart finishes both updates. Save your work first.' :
                busy ? "Andromeda is updating. You can restart when it's done." :
                state.readyCount ? `Your computer restarts to install ${quantity(state.readyCount, 'update')}. Save your work first.` :
                    'Your computer restarts to install updates. Save your work first.';
            return view(RESTART, 'Restart to update',
                combined ? `${short} and Andromeda updates ready, restart to update` : `${short} updates ready, restart to update`,
                'Ready to install', body, busy || state.restarting ? [later] : [later, restart]);
        }
        case 'failed':
            return view(ERROR, `${short} update failed`, `${short} update failed`,
                'Update failed', failureBody(failure), [action('dismiss', 'Dismiss'), ...detailActions, retry]);
        }
    }
    return {phase, key, chip: {visible: false}, card: null};
}

function checkedAgo(checkedAt, now) {
    const age = now - checkedAt;
    for (const [noun, seconds] of [['day', DAY], ['hour', 3600], ['minute', 60]]) {
        if (age >= seconds)
            return `${quantity(Math.floor(age / seconds), noun)} ago`;
    }
    return 'just now';
}

export function osUpdateAboutView(state, {names: {full}, now, software = false, andromeda = 'other'}) {
    const row = (title, subtitle, actions = [], busy = false, sensitive = true) =>
        ({title, subtitle, actions, busy, sensitive});
    const {phase, failure} = osUpdateState(state);
    const detailActions = software ? [details] : [];
    if (phase === 'downloading')
        return row(`Downloading ${full} updates`, state.percent === null ? '' : `${state.percent}%`);
    if (state.checking)
        return row(`${full} updates`, 'Checking for updates', [], true);
    if (phase === 'ready')
        return row(`${full} is ready to update`, 'Your computer restarts to install the updates.',
            [restart], false, andromeda !== 'busy' && !state.restarting);
    if (phase === 'failed')
        return row(`${full} update failed`, failureBody(failure), [...detailActions, retry]);
    if (state.checkFailed)
        return row(`${full} updates`, 'Could not check for updates.', [check]);
    const age = state.checkedAt === null ? '' : checkedAgo(state.checkedAt, now);
    if (phase === 'available') {
        const updates = quantity(state.count, 'update');
        const fixes = securityFixes(state.security);
        return row(`${full} update available`, state.security ?
            `${updates} · ${fixes} · checked ${age}` : `${updates} · checked ${age}`, [...detailActions, update]);
    }
    return row(`${full} is up to date`, age ? `Checked ${age}` : '', [check]);
}
