export const OS_UPDATES_ENABLED = 'os-updates-enabled';
export const OS_UPDATES_REMINDER = 'os-updates-reminder';
export const OS_UPDATES_SWITCH_SUBTITLE = "Downloads updates and shows a yellow dot by the battery when they're ready";
export const REMINDER_CHOICES = {day: 'Every day', week: 'Every week', month: 'Every month'};
export const REMINDER_SUBTITLE = 'Important security fixes show the dot right away';

export const OS_UPDATES_PATH = '/org/gnome/Shell/Extensions/Andromeda/OsUpdates';
export const OS_UPDATES_INTERFACE = 'org.gnome.Shell.Extensions.Andromeda.OsUpdates';
export const OS_UPDATES_XML = `<node><interface name="${OS_UPDATES_INTERFACE}">
    <method name="GetState"><arg type="s" direction="out" name="state"/></method>
    <method name="Activate"><arg type="s" direction="in" name="action"/></method>
    <signal name="Changed"/>
</interface></node>`;

export const CHECK_TIMING = {status: 10, firstCheck: 180, interval: 21600, settle: 2, foreignIdle: 60, foreignGrace: 10, packages: 10};
const DAY = 86400;

const action = (id, label, primary = false) => ({id, label, primary});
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
    return `Update ${name} in the background`;
}

export function reminderTitle(name) {
    return `Remind me about ${name} updates`;
}

export function lastFullUpdate(transactions) {
    // History.list returns newest first. Count packages without unpacking their names.
    for (let i = 0; i < transactions.n_children(); i++) {
        const transaction = transactions.get_child_value(i);
        if (transaction.lookup_value('status', null).get_string()[0] === 'Ok' &&
            transaction.lookup_value('upgraded', null).n_children() >= 10)
            return transaction.lookup_value('end', null).get_int64();
    }
    return 0;
}

export function reminderDelay({urgent, lastUpdate}, reminder, now) {
    const days = {day: 1, week: 7, month: 30};
    if (urgent || !lastUpdate)
        return 0;
    return Math.max(0, lastUpdate + days[reminder] * DAY - now);
}

export function reminderDue(state, reminder, now) {
    return reminderDelay(state, reminder, now) === 0;
}

export function backgroundDownload(state, conditions, reminder, now) {
    if (state.unauthorized || !osUpdateCanCheck(conditions) || !reminderDue(state, reminder, now))
        return false;
    const {phase, failure} = osUpdateState(state);
    return phase === 'available' || (failure === 'install' && state.count > 0 && now - state.mtime >= DAY);
}

export function skipUpdatePlan(action, pending, canUnschedule) {
    if (pending && !canUnschedule)
        return {unschedule: false, choice: null};
    return {unschedule: !!pending, choice: `skip-${action}`};
}

export async function skipUpdate(action, pending, unschedule, arm, activate) {
    // Keep the ordinary power action synchronous unless a transaction needs canceling.
    const plan = skipUpdatePlan(action, pending, !!unschedule);
    let result = 'done';
    if (plan.unschedule) {
        try {
            result = await unschedule();
        } catch {
            result = 'refused';
        }
    }
    if (result === 'expired')
        return;
    if (plan.choice && result === 'done')
        arm(plan.choice);
    activate();
}

export function matchesExitType(choice, type) {
    if (choice === 'skip-poweroff')
        return type === 1;
    return (type === 2 || type === 3) &&
        ['reboot', 'poweroff', 'skip-reboot', 'firmware'].includes(choice);
}

export function updateMenuRows({ready, busy}, {canRestart, canPowerOff}) {
    if (!ready)
        return [];
    return [
        {action: 'reboot', label: 'Update and restart', icon: 'restart', visible: canRestart, sensitive: !busy},
        {action: 'poweroff', label: 'Update and power off', icon: 'power', visible: canPowerOff, sensitive: !busy},
    ];
}

export function updateDialog(choice, time, others, blocked) {
    const install = choice === 'reboot' || choice === 'poweroff';
    const powerOff = choice === 'poweroff' || choice === 'skip-poweroff';
    const action = powerOff ? 'power off' : 'restart';
    const label = install ? powerOff ? 'Update and power off' : 'Update and restart' : powerOff ? 'Power off' : 'Restart';
    const title = blocked ? `Apps are blocking ${action}` : `${label}?`;
    let description;
    if (blocked)
        description = `Cancel to save your work in these apps, or ${action} anyway. Unsaved work will be lost.`;
    else if (others)
        description = install
            ? powerOff ? 'Updating and powering off signs everyone out. Unsaved work may be lost.'
                : 'Updating and restarting signs everyone out. Unsaved work may be lost.'
            : powerOff ? 'Powering off signs everyone out. Unsaved work may be lost.'
                : 'Restarting signs everyone out. Unsaved work may be lost.';
    else if (install)
        description = powerOff ? `This device will install updates and power off in ${time}.`
            : `This device will restart and install updates in ${time}.`;
    else
        description = powerOff ? `This device will power off automatically in ${time}. The update will wait until later.`
            : `This device will restart automatically in ${time}. The update will wait until later.`;
    return {title, description, button: blocked ? `${label} anyway` : label,
        icon: install ? powerOff ? 'power' : 'restart' : null};
}

export function osUpdateDue({started, attempted, packagesDue = Infinity}, timing = CHECK_TIMING) {
    const scheduled = attempted === null ? started + timing.firstCheck : attempted + timing.interval;
    return Math.min(scheduled, packagesDue);
}

export function osUpdateCanCheck({available, metered, powerSaver, locked}) {
    return available && !metered && !powerSaver && !locked;
}

export function offlineUpdateKind({status, cmd_line: command, target_releasever: target, system_releasever: system}) {
    if (status === 'transaction-incomplete')
        return 'failed';
    if (status === 'ready' || status === 'download-complete')
        return command === 'dnf5daemon-server' && Boolean(system) && target === system ? 'ready' : 'other';
    return 'idle';
}

export async function applyOfflineStatus(session, status, mtime, client, cancellable) {
    // Software can prepare an update before our first check. Publish its status
    // together with the history that determines whether the reminder is due.
    let lastUpdate = session.lastUpdate;
    if (lastUpdate === undefined && offlineUpdateKind(status) === 'ready')
        lastUpdate = await client.lastUpdate(cancellable);
    cancellable?.set_error_if_cancelled();
    Object.assign(session, {status, mtime, lastUpdate});
}

export function authorizationRefused(session, interactive) {
    delete session.retriedInstall;
    if (!interactive)
        session.unauthorized = true;
}

export function osUpdateState(state) {
    if (state.downloading)
        return {phase: 'downloading'};
    const offline = offlineUpdateKind(state.status);
    if (offline === 'ready')
        return {phase: 'ready'};
    if (state.downloadFailure)
        return {phase: 'failed', failure: 'download'};
    if (offline === 'failed' && (state.retriedInstall === undefined || state.mtime !== state.retriedInstall))
        return {phase: 'failed', failure: 'install'};
    if (offline !== 'other' && state.count > 0)
        return {phase: 'available'};
    return {phase: 'idle'};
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
        "The download didn't finish. Andromeda will try again later.";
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
