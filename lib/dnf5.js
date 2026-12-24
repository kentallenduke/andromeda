import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {io} from './appColors.js';
import {enumerate} from './desktopStore.js';
import {DownloadProgress, lastFullUpdate, offlineUpdateKind} from './osUpdates.js';

export const DNF_NAME = 'org.rpm.dnf.v0';
export const DNF_PATH = '/org/rpm/dnf/v0';
export const NO_TIMEOUT = 0x7fffffff;
const TIMEOUT = 60000;
const MODIFIED = 'time::modified,time::modified-usec';
const modifiedTime = info => info.get_attribute_uint64('time::modified') +
    info.get_attribute_uint32('time::modified-usec') / GLib.USEC_PER_SEC;

const options = entries => new GLib.Variant('(a{sv})', [Object.fromEntries(
    Object.entries(entries).map(([key, [type, value]]) => [key, new GLib.Variant(type, value)]))]);
const empty = options({});
const interactive = options({interactive: ['b', true]});

// dnf5daemon lists updates held back by conflicts as Skipped items.
function actionable(resolved) {
    const items = resolved.get_child_value(0);
    for (let i = 0; i < items.n_children(); i++) {
        if (items.get_child_value(i).get_child_value(0).get_string()[0] !== 'Skipped')
            return true;
    }
    return false;
}

export function dnf5IsAtomic() {
    return GLib.file_test('/run/ostree-booted', GLib.FileTest.EXISTS);
}

export function dnf5SystemBus(cancellable) {
    if (GLib.getenv('ANDROMEDA_UPDATE_TESTING') === '1')
        throw new Error('OS update tests require a private bus');
    return new Promise((resolve, reject) => Gio.bus_get(Gio.BusType.SYSTEM, cancellable, (_source, result) => {
        try {
            resolve(Gio.bus_get_finish(result));
        } catch (error) {
            reject(error);
        }
    }));
}

export async function dnf5Activatable(bus, cancellable) {
    const reply = await io(bus, 'call', 'call_finish', 'org.freedesktop.DBus', '/org/freedesktop/DBus',
        'org.freedesktop.DBus', 'ListActivatableNames', null, null, Gio.DBusCallFlags.NONE, TIMEOUT, cancellable);
    return reply.get_child_value(0).get_strv().includes(DNF_NAME);
}

export function dnf5NotAuthorized(error) {
    return /\bnot authorized\b/i.test(error.message);
}

function monitorDirectory(directory, cancellable) {
    if (directory.query_file_type(Gio.FileQueryInfoFlags.NONE, cancellable) !== Gio.FileType.DIRECTORY)
        return null;
    try {
        return directory.monitor_directory(Gio.FileMonitorFlags.WATCH_MOVES, cancellable);
    } catch {
        // The directory can disappear before the monitor is installed.
        return null;
    }
}

export async function waitForOfflineDownload(directory, packages, idleSeconds, cancellable, {grace, onWait, checkReady}) {
    const packageMonitor = monitorDirectory(packages, cancellable);
    if (!packageMonitor)
        return 'inactive';

    let offlineMonitor;
    let offlineSignal;
    let timer = 0;
    let idle = false;
    let statusPending = true;
    let wake = null;
    const requestStatus = () => {
        statusPending = true;
        wake?.();
    };
    const reset = seconds => {
        if (timer)
            GLib.source_remove(timer);
        idle = false;
        timer = GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, Math.max(1, Math.ceil(seconds * 1000)), () => {
            timer = 0;
            idle = true;
            requestStatus();
        });
    };
    const packageSignal = packageMonitor.connect('changed', () => reset(idleSeconds));
    const cancelId = cancellable.connect(requestStatus);
    try {
        let latest = 0;
        if (grace) {
            reset(grace);
        } else {
            try {
                const info = await io(packages, 'query_info_async', 'query_info_finish',
                    MODIFIED, Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, cancellable);
                latest = modifiedTime(info);
                for (const entry of await enumerate(packages, MODIFIED, cancellable))
                    latest = Math.max(latest, modifiedTime(entry));
            } catch {
                // A removed or unreadable package directory may have no timestamps.
            }
        }
        if (!timer && !idle) {
            const remaining = latest + idleSeconds - GLib.get_real_time() / GLib.USEC_PER_SEC;
            if (remaining <= 0)
                return 'inactive';
            reset(remaining);
        }

        offlineMonitor = monitorDirectory(directory, cancellable);
        offlineSignal = offlineMonitor?.connect('changed', requestStatus);
        onWait();
        while (!cancellable.is_cancelled()) {
            if (!statusPending)
                await new Promise(resolve => { wake = resolve; });
            wake = null;
            if (cancellable.is_cancelled())
                break;
            statusPending = false;
            const expired = idle;
            if (await checkReady())
                return 'finished';
            if (expired && idle && !statusPending)
                return 'idle';
        }
        return 'finished';
    } finally {
        cancellable.disconnect(cancelId);
        packageMonitor.disconnect(packageSignal);
        packageMonitor.cancel();
        if (offlineMonitor) {
            offlineMonitor.disconnect(offlineSignal);
            offlineMonitor.cancel();
        }
        if (timer)
            GLib.source_remove(timer);
    }
}

export class Dnf5 {
    constructor(bus) {
        this._bus = bus;
    }

    _call(path, iface, method, params, cancellable = null, timeout = TIMEOUT) {
        return io(this._bus, 'call', 'call_finish', DNF_NAME, path, `${DNF_NAME}.${iface}`, method,
            params, null, Gio.DBusCallFlags.NONE, timeout, cancellable);
    }

    async _session(cancellable, task) {
        cancellable?.set_error_if_cancelled();
        // Keep the path even if the caller cancels while the daemon creates the session.
        const reply = await this._call(DNF_PATH, 'SessionManager', 'open_session', empty);
        const path = reply.get_child_value(0).get_string()[0];
        try {
            cancellable?.set_error_if_cancelled();
            return await task(path);
        } finally {
            // This can wait behind a running call on the daemon. It doesn't gate the UI.
            this._call(DNF_PATH, 'SessionManager', 'close_session', new GLib.Variant('(o)', [path]),
                null, NO_TIMEOUT).catch(() => {});
        }
    }

    async _status(path, cancellable) {
        const reply = await this._call(path, 'Offline', 'get_status', null, cancellable);
        return {pending: reply.get_child_value(0).get_boolean(), ...reply.get_child_value(1).recursiveUnpack()};
    }

    status(cancellable) {
        return this._session(cancellable, path => this._status(path, cancellable));
    }

    async lastUpdate(cancellable) {
        try {
            return await this._session(cancellable, async path => {
                const reply = await this._call(path, 'History', 'list', options({
                    since: ['x', Math.floor(GLib.get_real_time() / GLib.USEC_PER_SEC) - 31 * 86400],
                    transaction_attrs: ['as', ['end', 'status']], package_attrs: ['as', ['name']],
                }), cancellable);
                return lastFullUpdate(reply.get_child_value(0));
            });
        } catch {
            cancellable.set_error_if_cancelled();
            return 0;
        }
    }

    check(onStatus, cancellable) {
        return this._session(cancellable, async path => {
            await onStatus(await this._status(path, cancellable));
            const packages = (await this._call(path, 'rpm.Rpm', 'list', options({
                scope: ['s', 'upgrades'], 'latest-limit': ['i', 1], package_attrs: ['as', ['nevra', 'download_size']],
            }), cancellable)).get_child_value(0);
            const count = packages.n_children();
            let size = 0;
            for (let i = 0; i < count; i++)
                size += packages.get_child_value(i).lookup_value('download_size', null)?.get_uint64() ?? 0;
            let security = 0;
            let urgent = false;
            try {
                const advisories = (await this._call(path, 'Advisory', 'list', options({
                    advisory_attrs: ['as', ['advisoryid', 'type', 'severity']], availability: ['s', 'updates'],
                }), cancellable)).get_child_value(0);
                for (let i = 0; i < advisories.n_children(); i++) {
                    const advisory = advisories.get_child_value(i);
                    if (advisory.lookup_value('type', null)?.get_string()[0] === 'security') {
                        security++;
                        const severity = advisory.lookup_value('severity', null)?.get_string()[0].toLowerCase();
                        urgent ||= severity === 'important' || severity === 'critical';
                    }
                }
            } catch {
                cancellable.set_error_if_cancelled();
            }
            // Updates held back by conflicts (e.g. a third-party repo lagging behind) are listed but can't be
            // installed, so offer updates only when the upgrade resolves to at least one real package.
            try {
                const resolved = await this._resolveUpgrade(path, cancellable);
                if (resolved.get_child_value(1).get_uint32() !== 2 && !actionable(resolved))
                    return {count: 0, size: 0, security: 0, urgent: false};
            } catch {
                cancellable.set_error_if_cancelled();
            }
            return {count, size, security, urgent};
        });
    }

    async _resolveUpgrade(path, cancellable = null) {
        await this._call(path, 'rpm.Rpm', 'upgrade', new GLib.Variant('(asa{sv})', [[], {}]), cancellable);
        return this._call(path, 'Goal', 'resolve', empty, cancellable);
    }

    prepare(onProgress, {interactive = true} = {}) {
        return this._session(null, async path => {
            const resolved = await this._resolveUpgrade(path);
            if (resolved.get_child_value(1).get_uint32() === 2)
                throw new Error('dnf5daemon could not resolve the transaction');
            if (!actionable(resolved))
                return false;

            const progress = new DownloadProgress();
            const sub = this._bus.signal_subscribe(DNF_NAME, `${DNF_NAME}.Base`, null, path, null,
                Gio.DBusSignalFlags.NONE, (_bus, _sender, _path, _iface, signal, args) => {
                    if (!['download_add_new', 'download_progress', 'download_end'].includes(signal))
                        return;
                    // Match the session payload as well as the signal's object path.
                    if (args.get_child_value(0).get_string()[0] !== path)
                        return;
                    let value;
                    if (signal === 'download_add_new' || signal === 'download_progress')
                        value = args.get_child_value(3).get_int64();
                    else
                        value = args.get_child_value(2).get_uint32();
                    const before = progress.percent;
                    const percent = progress.update(signal, args.get_child_value(1).get_string()[0], value);
                    if (percent !== before)
                        onProgress(percent);
                });
            try {
                await this._call(path, 'Goal', 'do_transaction', options({
                    offline: ['b', true], downloadonly: ['b', true], interactive: ['b', interactive],
                }), null, NO_TIMEOUT);
                return true;
            } finally {
                this._bus.signal_unsubscribe(sub);
            }
        });
    }

    async _offlineAction(path, method, params = interactive) {
        const reply = await this._call(path, 'Offline', method, params, null, NO_TIMEOUT);
        if (!reply.get_child_value(0).get_boolean())
            throw new Error(reply.get_child_value(1).get_string()[0]);
    }

    unschedule() {
        return this._session(null, async path => {
            const status = await this._status(path, null);
            if (!status.pending)
                return status;
            await this._offlineAction(path, 'cancel_with_options');
            return this._status(path, null);
        });
    }

    restart(reboot, canRestart, action = 'reboot') {
        return this._session(null, async path => {
            const status = await this._status(path, null);
            if (offlineUpdateKind(status) !== 'ready' || !canRestart())
                return status;
            const finish = value => this._offlineAction(path, 'set_finish_action_with_options',
                new GLib.Variant('(sa{sv})', [value, {interactive: new GLib.Variant('b', true)}]));
            let scheduled = false;
            let actionSet = false;
            try {
                await finish(action);
                actionSet = true;
                await this._offlineAction(path, 'schedule_for_next_boot');
                scheduled = true;
                if (!canRestart())
                    throw new Error('Restart unavailable');
                await reboot();
            } catch {
                try {
                    if (scheduled && !status.pending)
                        await this._offlineAction(path, 'cancel_with_options');
                } finally {
                    if (actionSet)
                        await finish('reboot');
                }
            }
            return this._status(path, null);
        });
    }
}
