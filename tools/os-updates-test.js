import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {io} from '../lib/appColors.js';
import {Dnf5, DNF_NAME, DNF_PATH, dnf5Activatable, dnf5NotAuthorized, waitForOfflineDownload} from '../lib/dnf5.js';
import {CHECK_TIMING, DownloadProgress, offlineUpdateKind, osNames, osUpdateAboutView, osUpdateDue,
    applyOfflineStatus, authorizationRefused, backgroundDownload, lastFullUpdate, reminderDue, skipUpdate, skipUpdatePlan,
    updateMenuRows, updateDialog, osUpdateState, matchesExitType, reminderDelay,
    osUpdatesSwitchTitle, reminderTitle, REMINDER_CHOICES, OS_UPDATES_SWITCH_SUBTITLE, REMINDER_SUBTITLE} from '../lib/osUpdates.js';
import {andromedaUpdatePhase, updateChipView} from '../lib/updateView.js';
import {updateGIcon} from '../lib/updateIcons.js';
import {removeTempTree} from './temp-dir-test-utils.js';

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

const ready = {status: 'download-complete', cmd_line: 'dnf5daemon-server', target_releasever: '45', system_releasever: '45'};
const failed = {status: 'transaction-incomplete'};
const downloadFailure = 'download:123';
const state = {status: {}, count: 295, security: 26, size: 1_700_000_000, mtime: '20.1', checkedAt: 100};
const names = osNames('Fedora Linux');
const about = (overrides = {}, options = {}) =>
    osUpdateAboutView({...state, ...overrides}, {names, software: true, now: 400, ...options});
const labels = actions => actions.map(({label}) => label).join('|');

assert(names.full === 'Fedora Linux' && names.short === 'Fedora' && osNames(null).short === 'System' &&
    osNames('Test Linux Edition').short === 'Test Linux Edition', 'Use os-release and remove only a trailing Linux');
assert(osUpdateDue({started: 6, attempted: null}) === 186 && osUpdateDue({started: 6, attempted: 196}) === 21796,
    'First check at 3 minutes, later checks 6 hours after the last attempt');
assert(CHECK_TIMING.foreignIdle === 60 && CHECK_TIMING.packages === 10 &&
    osUpdateDue({started: 6, attempted: null, packagesDue: 30}) === 30 &&
    osUpdateDue({started: 6, attempted: null, packagesDue: 200}) === 186,
'The earlier of database debounce and regular check is due');
const now = 40 * 86400;
for (const [interval, days] of [['day', 1], ['week', 7], ['month', 30]]) {
    const lastUpdate = now - days * 86400;
    assert(reminderDelay({lastUpdate}, interval, now - 1) === 1 && reminderDelay({lastUpdate}, interval, now) === 0 &&
        reminderDelay({lastUpdate}, interval, now + 1) === 0 &&
        reminderDue({lastUpdate}, interval, now) && !reminderDue({lastUpdate}, interval, now - 1),
        `Reminder boundary for ${interval}`);
}
assert(reminderDelay({}, 'week', now) === 0 && reminderDelay({lastUpdate: now, urgent: true}, 'month', now) === 0,
    'Missing history and urgent security updates are due immediately');
const transaction = (end, count, status = 'Ok') => ({
    end: new GLib.Variant('x', end), status: new GLib.Variant('s', status),
    upgraded: new GLib.Variant('aa{sv}', Array.from({length: count}, () => ({name: new GLib.Variant('s', 'pkg')}))),
});
const history = rows => new GLib.Variant('aa{sv}', rows);
assert(lastFullUpdate(history([transaction(40, 20, 'Error'), transaction(30, 9),
    transaction(20, 10), transaction(10, 11)])) === 20, 'Only the newest successful upgrade of at least ten counts');
assert(lastFullUpdate(history([transaction(30, 9), transaction(30, 1)])) === 0 &&
    lastFullUpdate(history([])) === 0, 'Small transactions stay separate even when they end in the same second');
const conditions = {available: true, metered: false, locked: false, powerSaver: false};
const auto = (data, network = {}) => backgroundDownload({...state, ...data}, {...conditions, ...network}, 'week', now);
assert(auto({}) && !auto({lastUpdate: now}) && !auto({unauthorized: true}) && !auto({status: ready}) &&
    !auto({}, {metered: true}) && !auto({}, {locked: true}) && !auto({}, {powerSaver: true}) && !auto({}, {available: false}),
'Background downloads require due updates, rights and suitable conditions');
assert(!auto({status: failed, mtime: now - 86399}) && auto({status: failed, mtime: now - 86400}),
    'A failed installation waits one day');
const retry = {...state, status: failed, mtime: now - 86399, retriedInstall: now - 86399};
authorizationRefused(retry, true);
assert(osUpdateState(retry).failure === 'install' && !auto(retry) && auto({...retry, mtime: now - 86400}),
    'Dismissing Try Again restores the failed install and its one-day background delay');
for (const lastUpdate of [now, 0]) {
    const session = {...state};
    const cancellable = new Gio.Cancellable();
    let reads = 0;
    const client = {async lastUpdate() {
        reads++;
        return lastUpdate;
    }};
    await applyOfflineStatus(session, {}, 0, client, cancellable);
    assert(!reads, 'An idle status needs no history lookup');
    const pending = applyOfflineStatus(session, ready, 0, client, cancellable);
    assert(osUpdateState(session).phase !== 'ready', 'A prepared update waits for history before publication');
    await pending;
    assert(osUpdateState(session).phase === 'ready' && reminderDue(session, 'week', now) === !lastUpdate,
        'The first ready status uses recent history and treats a zero result as due');
    await applyOfflineStatus(session, ready, 0, client, cancellable);
    assert(reads === 1, 'A completed history lookup, including zero, is reused');
}
assert(osUpdateState({...state, status: ready, downloadFailure}).phase === 'ready' &&
    osUpdateState({...state, status: ready, downloading: true}).phase === 'downloading' &&
    osUpdateState({...state, status: {...ready, target_releasever: '46'}}).phase === 'idle',
'Downloads take precedence and only eligible offline updates are ready');
const capabilities = {canRestart: true, canPowerOff: false};
for (const action of ['reboot', 'poweroff']) {
    const plain = skipUpdatePlan(action, false, true);
    const pendingPlan = skipUpdatePlan(action, true, true);
    const unavailable = skipUpdatePlan(action, true, false);
    assert(!plain.unschedule && plain.choice === `skip-${action}` && pendingPlan.unschedule &&
        pendingPlan.choice === plain.choice && !unavailable.unschedule && unavailable.choice === null,
    `Only a pending, cancellable update needs a daemon call for ${action}`);
    const calls = [];
    const skip = (pending, unschedule) => skipUpdate(action, pending, unschedule,
        choice => calls.push(choice), () => calls.push('activate'));
    const expected = `skip-${action},activate`;
    const done = skip(false, () => calls.push('daemon'));
    assert(calls.join() === expected, `Plain ${action} activates synchronously without the daemon`);
    await done;
    calls.length = 0;
    const pending = skip(true, async () => {
        calls.push('unschedule');
        return 'done';
    });
    assert(calls.join() === 'unschedule', `Pending ${action} waits for cancellation`);
    await pending;
    assert(calls.join() === `unschedule,${expected}`, `Pending ${action} arms after cancellation`);
    calls.length = 0;
    await skip(true, null);
    assert(calls.join() === 'activate', `Unavailable cancellation opens the stock ${action} dialog`);
    calls.length = 0;
    await skip(true, () => 'refused');
    assert(calls.join() === 'activate', `A still pending update opens the stock ${action} dialog`);
    calls.length = 0;
    await skip(true, () => { throw new Error('Daemon unavailable'); });
    assert(calls.join() === 'activate', `Failed cancellation still opens the stock ${action} dialog`);
    calls.length = 0;
    await skip(true, () => 'expired');
    assert(!calls.length, `Expired cancellation drops ${action}`);
}
for (const choice of ['reboot', 'poweroff', 'skip-reboot', 'skip-poweroff', 'firmware']) {
    const types = choice === 'skip-poweroff' ? [1] : [2, 3];
    for (const type of [0, 1, 2, 3])
        assert(matchesExitType(choice, type) === types.includes(type), `Dialog type ${type} for ${choice}`);
}
assert(!updateMenuRows({ready: false}, capabilities).length, 'No extra actions before ready');
const files = new Set();
for (const kind of ['update', 'power', 'restart']) {
    for (const ring of [true, false]) {
        const icon = updateGIcon(kind, ring);
        assert(icon instanceof Gio.FileIcon && icon.get_file().query_exists(null) && icon === updateGIcon(kind, ring),
            `Cached file icon for ${kind} with ring ${ring}`);
        files.add(icon.get_file().get_path());
    }
}
assert(files.size === 6, 'Each kind and ring combination has its own file');
for (const busy of [true, false]) {
    const rows = updateMenuRows({ready: true, due: false, busy}, capabilities);
    assert(labels(rows) === 'Update and restart|Update and power off' && rows[0].visible && !rows[1].visible &&
        rows.every(row => row.sensitive === !busy) && rows[0].icon === 'restart' && rows[1].icon === 'power',
    'Capabilities and Andromeda activity gate each menu row');
}
for (const [choice, button, description] of [
    ['reboot', 'Update and restart', 'This device will restart and install updates in 10 seconds.'],
    ['poweroff', 'Update and power off', 'This device will install updates and power off in 10 seconds.'],
    ['skip-reboot', 'Restart', 'This device will restart automatically in 10 seconds. The update will wait until later.'],
    ['skip-poweroff', 'Power off', 'This device will power off automatically in 10 seconds. The update will wait until later.'],
]) {
    const dialog = updateDialog(choice, '10 seconds', false, false);
    const blocked = updateDialog(choice, '10 seconds', false, true);
    assert(dialog.icon === (choice.startsWith('skip') ? null : choice === 'reboot' ? 'restart' : 'power'),
        `Icon kind for ${choice}`);
    assert(dialog.title === `${button}?` && dialog.description === description && dialog.button === button &&
        blocked.button === `${button} anyway` && blocked.title === (choice.endsWith('reboot') ?
            'Apps are blocking restart' : 'Apps are blocking power off'), `Dialog for ${choice}`);
    assert(updateDialog(choice, '', true, false).description.includes('signs everyone out'), 'Other people are warned');
}
assert(osUpdatesSwitchTitle(names.short) === 'Update Fedora in the background' &&
    reminderTitle(names.short) === 'Remind me about Fedora updates' && Object.values(REMINDER_CHOICES).join() ===
    'Every day,Every week,Every month' && REMINDER_SUBTITLE === 'Important security fixes show the dot right away' &&
    OS_UPDATES_SWITCH_SUBTITLE === "Downloads updates and shows a yellow dot by the battery when they're ready",
'About settings use the background update wording');
assert(updateChipView({phase: 'installed'}, 'old', 'new').chip.label === 'Log out to finish',
    'Andromeda always offers logout when installed');
for (const phase of ['downloading', 'building', 'installing'])
    assert(andromedaUpdatePhase({phase}, 'same', 'same') === 'busy', `Andromeda is busy while ${phase}`);

for (const [overrides, title, subtitle, buttons, busy = false] of [
    [{checking: true}, 'Fedora Linux updates', 'Checking for updates', '', true],
    [{count: 0}, 'Fedora Linux is up to date', 'Checked 5 minutes ago', 'Check Now'],
    [{}, 'Fedora Linux update available', '295 updates · 26 security fixes · checked 5 minutes ago', 'Details|Update'],
    [{count: 1, security: 1}, 'Fedora Linux update available', '1 update · 1 security fix · checked 5 minutes ago', 'Details|Update'],
    [{downloading: true, percent: 34}, 'Downloading Fedora Linux updates', '34%', ''],
    [{downloading: true, percent: null}, 'Downloading Fedora Linux updates', '', ''],
    [{status: ready}, 'Fedora Linux is ready to update', 'Your computer restarts to install the updates.', 'Restart'],
    [{downloadFailure}, 'Fedora Linux update failed', "The download didn't finish. Andromeda will try again later.", 'Details|Try Again'],
    [{status: failed}, 'Fedora Linux update failed', "The update didn't finish. You can try again now.", 'Details|Try Again'],
    [{checkFailed: true}, 'Fedora Linux updates', 'Could not check for updates.', 'Check Now'],
]) {
    const row = about(overrides);
    assert(row.title === title && row.subtitle === subtitle && labels(row.actions) === buttons && row.busy === busy,
        `About matches the spec for ${title} / ${subtitle}`);
}
assert(labels(about({}, {software: false}).actions) === 'Update' &&
    !about({status: ready}, {andromeda: 'busy'}).sensitive, 'Settings shares the Details and Restart safety gates');

const tracker = new DownloadProgress();
const add = (id, bytes) => tracker.update('download_add_new', id, bytes);
const done = (id, status) => tracker.update('download_end', id, status);
const bytes = (id, size) => tracker.update('download_progress', id, size);
assert(bytes('unknown', 100) === 0 && add('a', 150) === 0 && add('b', 50) === 0 && bytes('a', 69) === 34,
    'Ignore unknown IDs and floor the aggregate percent');
assert(bytes('a', 50) === 34 && add('c', 100) === 34 && done('a', 2) === 34,
    'Late items, retries and failed items do not send progress backwards or fill the item');
assert(done('a', 0) === 50 && done('b', 1) === 66 && done('c', 0) === 99 && bytes('c', 0) === 99,
    'Completed and cached items contribute full bytes, and download caps at 99');
print('PASS: OS update views, precedence, scheduling, reminders and download progress');

// Keep the wire assertions runnable where private Unix sockets are blocked.
async function variantClientTest() {
    const path = `${DNF_PATH}/session/1`;
    const seen = [];
    const v = (type, value) => new GLib.Variant(type, value);
    const unit = () => v('()', []);
    let progressCallback, closeReply, subscribed, unsubscribed;
    let pending = false;
    let schedule = true;
    let finish = true;
    let emptyResolve = false;
    const emit = (name, params) => progressCallback(null, DNF_NAME, path, `${DNF_NAME}.Base`, name, params);
    const responses = {
        open_session: params => {
            assert(params.get_type_string() === '(a{sv})', 'open_session takes an options dictionary');
            return v('(o)', [path]);
        },
        get_status: () => v('(ba{sv})', [pending, Object.fromEntries(Object.entries(ready)
            .map(([key, value]) => [key, v('s', value)]))]),
        'Rpm.list': params => {
            const options = params.get_child_value(0);
            assert(options.lookup_value('latest-limit', null).get_type_string() === 'i' &&
                options.lookup_value('scope', null).get_string()[0] === 'upgrades', 'Package list wire options');
            return v('(aa{sv})', [[{nevra: v('s', 'package'), download_size: v('t', 17)}]]);
        },
        'History.list': params => {
            const options = params.get_child_value(0);
            const since = options.lookup_value('since', null);
            assert(since.get_type_string() === 'x' &&
                Math.abs(since.get_int64() - (GLib.get_real_time() / GLib.USEC_PER_SEC - 31 * 86400)) < 2 &&
                options.lookup_value('transaction_attrs', null).get_strv().join() === 'end,status' &&
                options.lookup_value('package_attrs', null).get_strv().join() === 'name', 'History list wire options');
            return v('(aa{sv})', [[transaction(123, 10)]]);
        },
        'Advisory.list': params => {
            assert(params.get_child_value(0).lookup_value('availability', null).get_string()[0] === 'updates',
                'Advisory list requests only updates');
            return v('(aa{sv})', [[{type: v('s', 'security'), severity: v('s', 'Important')}, {type: v('s', 'bugfix')}]]);
        },
        upgrade: params => {
            assert(params.get_type_string() === '(asa{sv})', 'upgrade takes specs and options');
            return unit();
        },
        resolve: () => v('(a(sssa{sv}a{sv})u)', [emptyResolve ? [['Skipped', '', '', {}, {}]] : [['Package', 'Upgrade', 'User', {}, {}]], 0]),
        do_transaction: (params, timeout) => {
            const options = params.get_child_value(0).recursiveUnpack();
            assert(options.offline && options.downloadonly && options.interactive && timeout === GLib.MAXINT32,
                'Download stays offline-only with interaction and an unlimited timeout');
            emit('download_add_new', v('(ossx)', [path, 'pkg', 'Package', 100]));
            emit('download_progress', v('(osxx)', [DNF_PATH, 'pkg', 100, 90]));
            emit('download_progress', v('(osxx)', [path, 'pkg', 100, 34]));
            emit('download_end', v('(osus)', [path, 'pkg', 0, '']));
            return unit();
        },
        set_finish_action_with_options: params => {
            assert(params.recursiveUnpack()[1].interactive, 'Finish action is interactive');
            seen.push(params.recursiveUnpack()[0]);
            return v('(bs)', [finish, '']);
        },
        schedule_for_next_boot: params => {
            assert(params.get_child_value(0).lookup_value('interactive', null).get_boolean(), 'Schedule is interactive');
            pending = schedule;
            return v('(bs)', [schedule, '']);
        },
        cancel_with_options: () => {
            pending = false;
            return v('(bs)', [true, '']);
        },
    };
    const bus = {
        call(_name, objectPath, iface, method, params, _type, _flags, timeout, _cancel, callback) {
            seen.push(method);
            if (method === 'close_session') {
                assert(params.get_child_value(0).get_string()[0] === path, 'Close the session that was opened');
                closeReply = () => callback(this, v('(b)', [true]));
                return;
            }
            assert(objectPath === (method === 'open_session' ? DNF_PATH : path), 'Call each method on its own session path');
            const key = method === 'list' ? `${iface.split('.').at(-1)}.list` : method;
            callback(this, responses[key](params, timeout));
        },
        call_finish: value => value,
        signal_subscribe(_name, iface, _signal, objectPath, _arg, _flags, callback) {
            subscribed = iface === `${DNF_NAME}.Base` && objectPath === path;
            progressCallback = callback;
            return 1;
        },
        signal_unsubscribe(id) { unsubscribed = id === 1; },
    };
    const client = new Dnf5(bus);
    assert(await client.lastUpdate(new Gio.Cancellable()) === 123, 'History supplies the last full update');
    closeReply();
    const result = await client.check(status => assert(status.status === ready.status, 'Status dictionary is recursively unpacked'),
        new Gio.Cancellable());
    assert(result.count === 1 && result.size === 17 && result.security === 1 && result.urgent, 'Package and advisory counts use the requested attributes');
    closeReply();
    const values = [];
    assert(await client.prepare(value => values.push(value)) && subscribed && unsubscribed && values.join() === '34,99',
        'Track only matching-session progress and disconnect at completion');
    closeReply();
    emptyResolve = true;
    assert(!await client.prepare(() => { throw new Error('Unexpected progress'); }) && seen.at(-2) === 'resolve',
        'A resolve with only held-back packages closes the session without starting a transaction');
    closeReply();
    const heldBack = await client.check(() => {}, new Gio.Cancellable());
    assert(heldBack.count === 0 && seen.at(-2) === 'resolve',
        'A check whose upgrades are all held back offers nothing to install');
    closeReply();
    let reboots = 0;
    const reboot = async () => {
        reboots++;
        throw new Error('Canceled');
    };
    await client.restart(reboot, () => true, 'poweroff');
    assert(seen.slice(-7).join() === 'poweroff,schedule_for_next_boot,cancel_with_options,set_finish_action_with_options,reboot,get_status,close_session',
        'Power off resets to reboot after cancellation');
    assert(seen.includes('cancel_with_options') && !pending && reboots === 1, 'Reboot cancellation rolls back the schedule');
    closeReply();
    schedule = false;
    await client.restart(reboot, () => true);
    assert(reboots === 1 && seen.at(-2) === 'get_status', 'Schedule failure refreshes state and skips reboot');
    closeReply();
    finish = false;
    await client.restart(reboot, () => true, 'poweroff');
    assert(reboots === 1 && seen.at(-2) === 'get_status', 'Finish action failure prevents the restart');
    closeReply();
    pending = true;
    await client.unschedule();
    assert(!pending && seen.at(-3) === 'cancel_with_options', 'Plain power actions unschedule a pending transaction');
    closeReply();
    await client.unschedule();
    assert(seen.at(-2) === 'get_status' && seen.at(-3) === 'open_session', 'Leave a prepared download alone');
    closeReply();
    print('PASS: dnf5 call signatures, progress filtering and restart rollback with deferred session close');
}

await variantClientTest();

async function foreignDownloadTest() {
    const root = Gio.File.new_for_path(GLib.dir_make_tmp('andromeda-dnf5-wait-XXXXXX'));
    const offline = root.get_child('offline');
    const packages = root.get_child('packages');
    const rpm = packages.get_child('partial.rpm');
    const stateFile = offline.get_child('offline-transaction-state.toml');
    const cancellable = new Gio.Cancellable();
    const pendingTimers = new Set();
    const after = (ms, callback) => {
        const source = GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, ms, () => {
            pendingTimers.delete(source);
            callback();
        });
        pendingTimers.add(source);
    };
    let reads = 0;
    let ready = false;
    const wait = (idle, onWait = () => {}, grace = 0) => waitForOfflineDownload(offline, packages, idle, cancellable, {
        grace,
        onWait,
        checkReady: () => {
            reads++;
            return ready;
        },
    });
    const markOld = file => file.set_attribute_uint64('time::modified',
        Math.floor(GLib.get_real_time() / GLib.USEC_PER_SEC) - 120, Gio.FileQueryInfoFlags.NONE, null);
    const append = () => {
        const stream = rpm.append_to(Gio.FileCreateFlags.NONE, null);
        stream.write_all(new Uint8Array([1]), null);
        stream.close(null);
    };
    try {
        offline.make_directory(null);
        assert(await wait(60) === 'inactive' && reads === 0, 'No monitor or status reads for a missing packages directory');
        packages.make_directory(null);
        append();
        markOld(packages);
        markOld(rpm);
        assert(await wait(60) === 'inactive' && reads === 0, 'Stale package files do not block a prepare');
        append();
        const finished = await wait(0.8, () => {
            after(300, append);
            after(900, () => {
                ready = true;
                GLib.file_set_contents(stateFile.get_path(), 'download-complete');
            });
        });
        assert(finished === 'finished' && reads >= 2,
            'Writing an existing package resets the idle timer and an offline file change confirms readiness');
        ready = false;
        reads = 0;
        append();
        assert(await wait(0.15) === 'idle' && reads === 2, 'The idle timer rereads status before allowing our download');
        append();
        assert(await wait(60, () => {}, 0.15) === 'idle', 'Our own fresh files after a failure are not another download');
        assert(await wait(0.6, () => {
            after(50, append);
            after(450, () => {
                ready = true;
                GLib.file_set_contents(stateFile.get_path(), 'download-complete');
            });
        }, 0.2) === 'finished', 'A write after our failure means that someone else is still downloading');
        ready = false;
        append();
        assert(await wait(60, () => after(0, () => cancellable.cancel())) === 'finished',
            'Turning the feature off wakes and ends a waiting download');
    } finally {
        for (const source of pendingTimers)
            GLib.source_remove(source);
        removeTempTree(root);
    }
    print('PASS: foreign download freshness, file monitoring, idle fallback and cancellation');
}

await foreignDownloadTest();

async function exerciseClient(bus) {
    const call = (name, path, iface, method, args = null) => io(bus, 'call', 'call_finish',
        name, path, iface, method, args, null, Gio.DBusCallFlags.NO_AUTO_START, 5000, null);
    const control = (method, args = null) => call(DNF_NAME, DNF_PATH, 'org.andromeda.FakeDnf5', method, args);
    const scenario = stateData => control('SetScenario', new GLib.Variant('(s)', [JSON.stringify(stateData)]));
    const getCalls = async () => (await control('GetCalls')).deep_unpack()[0];
    const reboot = () => call('org.gnome.SessionManager', '/org/gnome/SessionManager', 'org.gnome.SessionManager', 'Reboot');
    const client = new Dnf5(bus);
    const cancellable = new Gio.Cancellable();
    assert(await dnf5Activatable(bus, cancellable), 'ListActivatableNames recognizes the private daemon');
    const result = await client.check(status => assert(!status.pending && !status.status, 'Check starts with status'), cancellable);
    assert(result.count === 295 && result.security === 26 && result.size === state.size, 'Package and advisory variants are handled');
    const recent = Math.floor(GLib.get_real_time() / GLib.USEC_PER_SEC);
    await scenario({history: [{end: recent, upgraded: 12, status: 'Error'}, {end: recent - 1, installed: 20, upgraded: 1},
        {end: recent - 2, upgraded: 10}], severity: 'CRITICAL'});
    assert(await client.lastUpdate(cancellable) === recent - 2 && (await client.check(() => {}, cancellable)).urgent,
        'The private daemon supplies history and urgent severity');
    await scenario({history: [{end: recent - 32 * 86400, upgraded: 10}]});
    assert(await client.lastUpdate(cancellable) === 0, 'Updates outside the history window are due');
    await scenario({historyError: true, unauthorized: true});
    assert(await client.lastUpdate(cancellable) === 0, 'Missing history is due');
    try {
        await client.prepare(() => {}, {interactive: false});
        throw new Error('Unexpected authorization');
    } catch (error) {
        assert(dnf5NotAuthorized(error), 'Automatic downloads never prompt');
    }
    await scenario({advisoryError: true});
    const noSecurity = await client.check(() => {}, cancellable);
    assert(noSecurity.count === 295 && noSecurity.security === 0, 'An advisory error preserves the package count');

    const before = (await getCalls()).do_transaction;
    await scenario({foreignDownload: true});
    assert((await client.status(null)).status === 'download-incomplete', 'The fixture can start a foreign download');
    await control('WriteForeignPackage');
    await control('FinishForeignDownload');
    assert(offlineUpdateKind(await client.status(null)) === 'ready' && (await getCalls()).do_transaction === before,
        'The fixture can finish a download independently of our transactions');
    await scenario({emptyResolve: true});
    assert(!await client.prepare(() => {}) && (await getCalls()).do_transaction === before, 'An empty resolve never runs a transaction');
    assert((await client.check(() => {}, cancellable)).count === 0, 'Held-back upgrades are not offered');
    await scenario({resolveError: true});
    const unresolved = await client.check(() => {}, cancellable);
    assert(unresolved.count === 295 && unresolved.size === state.size && unresolved.security === 26,
        'A failed resolve keeps the listed count, size and security fixes');
    await scenario({});
    const percents = [];
    await client.prepare(value => percents.push(value));
    assert(percents[0] === 34 && percents.at(-1) === 99 && offlineUpdateKind(await client.status(null)) === 'ready',
        'Transaction reports only its own progress and its status supplies ready');
    const cancelled = await client.restart(reboot, () => true);
    const counts = await getCalls();
    assert(!cancelled.pending && counts.Reboot === 1 && counts.cancel_with_options === 1,
        'Canceling the dialog unschedules our update');
    await scenario({status: 'ready', pending: true});
    assert((await client.restart(reboot, () => true)).pending && (await getCalls()).cancel_with_options === 1,
        'Canceling the dialog preserves an update already scheduled');
    await scenario({status: 'ready', scheduleError: true, invalidateOnSchedule: true});
    const stale = await client.restart(reboot, () => true);
    assert(!stale.status && (await getCalls()).Reboot === 2, 'Schedule failure rereads status without requesting reboot');
    await scenario({downloadError: 'Not authorized'});
    try {
        await client.prepare(() => {});
        throw new Error('Unauthorized download unexpectedly succeeded');
    } catch (error) {
        assert(dnf5NotAuthorized(error), 'Detect dnf5daemon authorization cancellation');
    }
    await scenario({resolveError: true});
    const transactions = (await getCalls()).do_transaction;
    try {
        await client.prepare(() => {});
        throw new Error('Unresolvable download unexpectedly started');
    } catch (error) {
        assert(error.message.includes('could not resolve'), 'Reject failed resolve');
    }
    const final = await getCalls();
    assert(final.do_transaction === transactions && final.open_session === final.close_session,
        'No transaction follows a failed resolve and each session closes');
}

async function privateBusTest() {
    const directory = GLib.dir_make_tmp('andromeda-dnf5-XXXXXX');
    let daemon, service, bus;
    try {
        const socket = `${directory}/bus`;
        GLib.mkdir_with_parents(`${directory}/services`, 0o700);
        GLib.file_set_contents(`${directory}/services/${DNF_NAME}.service`,
            `[D-BUS Service]\nName=${DNF_NAME}\nExec=/usr/bin/false\n`);
        GLib.file_set_contents(`${directory}/bus.conf`, `<busconfig><type>session</type><listen>unix:path=${socket}</listen>
            <servicedir>${directory}/services</servicedir>
            <policy context="default"><allow send_destination="*"/><allow receive_sender="*"/><allow own="*"/></policy></busconfig>`);
        daemon = Gio.Subprocess.new(['dbus-daemon', `--config-file=${directory}/bus.conf`, '--nofork', '--print-address=1'],
            Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE);
        const stream = new Gio.DataInputStream({base_stream: daemon.get_stdout_pipe()});
        const [address] = stream.read_line_utf8(null);
        if (!address) {
            const [, , error] = daemon.communicate_utf8(null, null);
            if (/Failed to bind socket.*(Permission denied|Operation not permitted)/i.test(error)) {
                print('SKIP: private D-Bus socket binding is unavailable');
                return;
            }
            throw new Error(error);
        }
        assert(address.startsWith(`unix:path=${socket},guid=`), 'Only connect to the fixture bus');
        bus = Gio.DBusConnection.new_for_address_sync(address, Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT |
            Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION, null, null);
        const fake = GLib.build_filenamev([GLib.path_get_dirname(GLib.filename_from_uri(import.meta.url)[0]), 'fake-dnf5.py']);
        service = Gio.Subprocess.new(['/usr/bin/python3', fake, '--bus-address', address, '--state-directory', `${directory}/offline`],
            Gio.SubprocessFlags.NONE);
        // gdbus wait watches the private name without activating the service.
        const wait = Gio.Subprocess.new(['gdbus', 'wait', '--address', address, '--timeout', '5', DNF_NAME], Gio.SubprocessFlags.NONE);
        await io(wait, 'wait_check_async', 'wait_check_finish', null);
        await exerciseClient(bus);
        print('PASS: dnf5 private D-Bus check, download, error handling, restart, rollback and session cleanup');
    } finally {
        bus?.close_sync(null);
        if (service) {
            service.force_exit();
            service.wait(null);
        }
        if (daemon) {
            daemon.force_exit();
            daemon.wait(null);
        }
        removeTempTree(Gio.File.new_for_path(directory));
    }
}

await privateBusTest();
