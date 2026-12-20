import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {io} from '../lib/appColors.js';
import {Dnf5, DNF_NAME, DNF_PATH, dnf5Activatable, dnf5NotAuthorized, waitForOfflineDownload} from '../lib/dnf5.js';
import {CHECK_TIMING, DownloadProgress, offlineUpdateKind, osNames, osUpdateAboutView, osUpdateCanCheck, osUpdateDue,
    osUpdatePillView, osUpdateSnooze, osUpdateSnoozed, osUpdateState, transactionUpdateCount,
    updatePillPosition} from '../lib/osUpdates.js';
import {andromedaUpdatePhase, updateChipView} from '../lib/updateView.js';
import {removeTempTree} from './temp-dir-test-utils.js';

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

const ready = {status: 'download-complete', cmd_line: 'dnf5daemon-server', target_releasever: '45', system_releasever: '45'};
const failed = {status: 'transaction-incomplete'};
const downloadFailure = 'download:123';
const state = {status: {}, count: 295, security: 26, readyCount: 281, size: 1_700_000_000, mtime: '20.1', checkedAt: 100};
const names = osNames('Fedora Linux');
const view = (overrides = {}, options = {}) =>
    osUpdatePillView({...state, ...overrides}, {names, software: true, formatSize: GLib.format_size, ...options});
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
assert(updatePillPosition(['fedora', 'share', 'settings'], 'settings', 'fedora', false) === 0 &&
    updatePillPosition(['andromeda', 'share', 'settings'], 'settings', 'andromeda', true) === 1 &&
    updatePillPosition(['share', 'settings'], 'settings', undefined, true) === 1,
'Pills enter beside their peer even with Swoop Share, and fall back to Quick Settings');
const canCheck = {available: true, metered: false, powerSaver: false, locked: false};
assert(osUpdateCanCheck(canCheck), 'The due check runs on an unmetered network');
for (const key in canCheck)
    assert(!osUpdateCanCheck({...canCheck, [key]: !canCheck[key]}), `Defer a due check for ${key}`);
assert(osUpdateSnooze(6) === 86406 && osUpdateSnoozed(86405, 86406) && !osUpdateSnoozed(86406, 86406),
    'Snooze lasts 24 hours and expires at the stored end time');

assert(offlineUpdateKind(ready) === 'ready' && offlineUpdateKind({...ready, status: 'ready'}) === 'ready',
    'Both daemon-ready states are offers');
for (const status of [{...ready, target_releasever: '46'}, {...ready, cmd_line: 'dnf5 upgrade --offline'}])
    assert(osUpdateState({...state, status}).phase === 'idle', 'Other offline jobs block the available pill');
assert(osUpdateState({...state, status: {status: 'download-incomplete'}}).phase === 'available', 'External incomplete downloads are ignored');
assert(osUpdateState({...state, status: ready}).phase === 'ready', 'New offers never displace prepared updates');
assert(osUpdateState({...state, status: failed, downloading: true}).phase === 'downloading', 'Our download wins');
assert(osUpdateState({...state, status: ready, downloadFailure}).failure === 'download', 'An undismissed download failure wins');
assert(osUpdateState({...state, status: failed}).key === 'install:20.1' &&
    osUpdateState({...state, status: failed}, 'install:20.1').phase === 'available' &&
    osUpdateState({...state, status: failed, mtime: '20.2'}, 'install:20.1').phase === 'failed',
'An install failure is dismissed by its state file modification time');
assert(osUpdateState({...state, downloadFailure}, downloadFailure).phase === 'available',
    'Only the matching download failure is dismissed');
const retried = {status: failed, retriedInstall: 'install:20.1', downloadFailure};
assert(osUpdateState({...state, ...retried}).failure === 'download' &&
    osUpdateState({...state, ...retried, mtime: '20.2'}).failure === 'install' &&
    view({...retried, dismissedDownload: downloadFailure}, {dismissed: 'install:20.1'}).phase === 'available',
'Retry and later download dismissal leave the old install failure dismissed');
assert(transactionUpdateCount({rpms: [{action: 'Upgrade'}, {action: 'Install'}, {action: 'Downgrade'},
    {action: 'Remove'}, {action: 'Reinstall'}, null]}) === 3 && transactionUpdateCount(null) === 0,
'Count only packages installed, upgraded or downgraded by the prepared transaction');

for (const [overrides, options, icon, label, accessibleName, meta, title, body, buttons] of [
    [{}, {}, 'folder-download-symbolic', 'Update Fedora', 'Fedora updates available',
        'Fedora Linux', 'Update available', '295 updates, including 26 security fixes.', 'Details|Later|Update'],
    [{}, {metered: true}, 'folder-download-symbolic', 'Update Fedora', 'Fedora updates available',
        'Fedora Linux', 'Update available', `295 updates, including 26 security fixes. This connection is metered, and the download is ${GLib.format_size(state.size)}.`,
        'Details|Later|Update Anyway'],
    [{downloading: true, percent: 34}, {}, 'spinner', 'Fedora 34%', 'Downloading Fedora updates, 34 percent',
        'Fedora Linux', 'Downloading updates', 'You can keep using your computer.', ''],
    [{downloading: true, percent: null}, {}, 'spinner', 'Downloading', 'Downloading Fedora updates',
        'Fedora Linux', 'Downloading updates', 'You can keep using your computer.', ''],
    [{status: ready}, {}, 'system-reboot-symbolic', 'Restart to update', 'Fedora updates ready, restart to update',
        'Fedora Linux', 'Ready to install', 'Your computer restarts to install 281 updates. Save your work first.', 'Later|Restart'],
    [{status: ready}, {andromeda: 'installed'}, 'system-reboot-symbolic', 'Restart to update',
        'Fedora and Andromeda updates ready, restart to update', 'Fedora Linux and Andromeda', 'Ready to install',
        'One restart finishes both updates. Save your work first.', 'Later|Restart'],
    [{status: ready}, {andromeda: 'busy'}, 'system-reboot-symbolic', 'Restart to update', 'Fedora updates ready, restart to update',
        'Fedora Linux', 'Ready to install', "Andromeda is updating. You can restart when it's done.", 'Later'],
    [{downloadFailure}, {}, 'dialog-error-symbolic', 'Fedora update failed', 'Fedora update failed',
        'Fedora Linux', 'Update failed', "The download didn't finish. You can try again now.", 'Dismiss|Details|Try Again'],
    [{status: failed}, {}, 'dialog-error-symbolic', 'Fedora update failed', 'Fedora update failed',
        'Fedora Linux', 'Update failed', "The update didn't finish. You can try again now.", 'Dismiss|Details|Try Again'],
]) {
    const {chip, card} = view(overrides, options);
    assert(chip.visible && chip.icon === icon && chip.label === label && chip.accessibleName === accessibleName &&
        card.meta === meta && card.title === title && card.body === body && labels(card.actions) === buttons,
    `Card and chip match the spec for ${title} / ${body}`);
}
assert(view({count: 1, security: 1}).card.body === '1 update, including 1 security fix.' &&
    view({count: 2, security: 0}).card.body === '2 updates.' &&
    view({count: 1, security: 0}, {metered: true}).card.body === `1 update. This connection is metered, and the download is ${GLib.format_size(state.size)}.`,
'Counts and metered warning use singular, plural and zero security forms');
assert(view({status: ready, readyCount: 1}).card.body === 'Your computer restarts to install 1 update. Save your work first.' &&
    view({status: ready, readyCount: 0}).card.body === 'Your computer restarts to install updates. Save your work first.',
'Ready count can be a single update or unknown');
assert(!view({status: ready}, {snoozed: true}).chip.visible && !view({count: 0}).card &&
    labels(view({}, {software: false}).card.actions) === 'Later|Update', 'Respect snooze, idle and missing Software');
const progress = view({downloading: true, percent: 34});
assert(progress.chip.widthReserve === 'Fedora 100%' && progress.card.progress === 0.34 &&
    progress.card.progressName === 'Fedora update progress', 'Progress and chip reserve the specified sizes');
const waiting = view({downloading: true, percent: null});
assert(waiting.chip.widthReserve === '' && waiting.card.progress === null, 'A foreign download has no progress or width reserve');
const andromeda = {phase: 'installed'};
assert(andromedaUpdatePhase(andromeda, 'old', 'new') === 'installed' &&
    !updateChipView(andromeda, 'old', 'new', {fedoraReady: true}).chip.visible &&
    updateChipView(andromeda, 'old', 'new', {fedoraReady: false}).chip.label === 'Log out to finish',
'Fedora readiness hides only the pending Andromeda logout and snoozing restores it');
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
    [{downloadFailure}, 'Fedora Linux update failed', "The download didn't finish. You can try again now.", 'Details|Try Again'],
    [{status: failed}, 'Fedora Linux update failed', "The update didn't finish. You can try again now.", 'Details|Try Again'],
    [{checkFailed: true}, 'Fedora Linux updates', 'Could not check for updates.', 'Check Now'],
]) {
    const row = about(overrides, {snoozed: true, dismissed: downloadFailure});
    assert(row.title === title && row.subtitle === subtitle && labels(row.actions) === buttons && row.busy === busy,
        `About matches the spec for ${title} / ${subtitle} independently of chip dismissal`);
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
print('PASS: OS update views, precedence, scheduling, failure identity and download progress');

// Keep the wire assertions runnable where private Unix sockets are blocked.
async function variantClientTest() {
    const path = `${DNF_PATH}/session/1`;
    const seen = [];
    const v = (type, value) => new GLib.Variant(type, value);
    const unit = () => v('()', []);
    let progressCallback, closeReply, subscribed, unsubscribed;
    let pending = false;
    let schedule = true;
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
        'Advisory.list': params => {
            assert(params.get_child_value(0).lookup_value('availability', null).get_string()[0] === 'updates',
                'Advisory list requests only updates');
            return v('(aa{sv})', [[{type: v('s', 'security')}, {type: v('s', 'bugfix')}]]);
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
    const result = await client.check(status => assert(status.status === ready.status, 'Status dictionary is recursively unpacked'),
        new Gio.Cancellable());
    assert(result.count === 1 && result.size === 17 && result.security === 1, 'Package and advisory counts use the requested attributes');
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
    await client.restart(reboot, () => true);
    assert(seen.includes('cancel_with_options') && !pending && reboots === 1, 'Reboot cancellation rolls back the schedule');
    closeReply();
    schedule = false;
    await client.restart(reboot, () => true);
    assert(reboots === 1 && seen.at(-2) === 'get_status', 'Schedule failure refreshes state and skips reboot');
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
    await scenario({advisoryError: true});
    const noSecurity = await client.check(() => {}, cancellable);
    assert(noSecurity.count === 295 && noSecurity.security === 0, 'An advisory error preserves the package count');

    await scenario({foreignDownload: true});
    assert((await client.status(null)).status === 'download-incomplete', 'The fixture can start a foreign download');
    await control('WriteForeignPackage');
    await control('FinishForeignDownload');
    assert(offlineUpdateKind(await client.status(null)) === 'ready' && !(await getCalls()).do_transaction,
        'The fixture can finish a download independently of our transactions');
    await scenario({emptyResolve: true});
    assert(!await client.prepare(() => {}) && !(await getCalls()).do_transaction, 'An empty resolve never runs a transaction');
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
