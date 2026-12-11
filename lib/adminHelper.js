import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {isAtomic, isLayered} from './compatibility.js';

const ENTRYPOINT = '/usr/libexec/andromeda-admin';
const SETUP_ENTRYPOINT = '/usr/libexec/andromeda/andromeda-admin';
const BUNDLE_MARKER = '.andromeda-helper-installed';
export const ADMIN_HELPER_MARKER = `/usr/libexec/andromeda/${BUNDLE_MARKER}`;
const POLICY_NAME = 'io.github.kentallenduke.Andromeda.policy';
const POLICY_PATH = `/usr/share/polkit-1/actions/${POLICY_NAME}`;
const BUNDLE_FILES = ['helper/andromeda-admin', 'helper/treehash.py', 'helper/verify.py',
    'tools/install-greeter-assets.js', 'lib/greeterTheme.js'];
const BROWSER_PACKAGES = 'helper/browser_packages.py';
const UPDATE_WORKER = 'helper/andromeda-update';
const UPDATE_WORKER_PATH = '/usr/libexec/andromeda/andromeda-update';
export const INSTALL_UPDATE_ACTION = 'io.github.kentallenduke.Andromeda.install-update';
const WIFI_DIRECT_HELPER = '/usr/libexec/andromeda/andromeda-wifi-direct';
const WIFI_DIRECT_ACCESS = `${WIFI_DIRECT_HELPER}-access`;
const WIFI_DIRECT_DROP_IN = '/etc/NetworkManager/conf.d/50-andromeda-quickshare.conf';
const WIFI_DIRECT_CLEANUP_PENDING = '/run/andromeda-wifi-direct-cleanup-pending';
const WIFI_DIRECT_FILES = ['helper/andromeda-wifi-direct', 'helper/andromeda-wifi-direct-access',
    'helper/49-andromeda-wifi-direct.rules'];
const WIFI_DIRECT_ACTION = 'io.github.kentallenduke.Andromeda.wifi-direct';
const WIFI_DIRECT_GRANT_WAIT_MS = 5000;
const WIFI_DIRECT_GRANT_RETRY_MS = 250;
const POLKIT = 'org.freedesktop.PolicyKit1';
const AUTHORITY = `${POLKIT}.Authority`;
const AUTHORITY_PATH = '/org/freedesktop/PolicyKit1/Authority';
export const WIFI_DIRECT_TITLE = 'Fast transfers without shared Wi-Fi';
export const WIFI_DIRECT_PACKAGE_REQUIRED = "Needs Andromeda's system package";
export const WIFI_DIRECT_MANUAL_INSTALL = 'Run sudo tools/install-wifi-direct.sh in the Andromeda folder';
const WIFI_DIRECT_PACKAGE_REPAIR = 'Reinstall Andromeda to repair fast transfers';
const WIFI_DIRECT_PACKAGE_UPDATE = 'Update the Andromeda system package';
const WIFI_DIRECT_STATUS_UNAVAILABLE = 'The Swoop Share Wi-Fi Direct status is unavailable';

export class AdminHelperError extends Error {
    constructor(packaged = false) {
        super(packaged ? "Andromeda's system helper is damaged. Reinstall Andromeda to repair it."
            : 'Login screen helper is damaged. Run sudo ./gdm-install.sh in the extension folder to repair it.');
    }
}

function queryInfo(file) {
    try {
        return file.query_info('standard::type,standard::symlink-target,unix::uid,unix::mode',
            Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
    } catch (error) {
        if (error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
            return null;
        throw error;
    }
}

function trusted(info, type) {
    return info?.get_file_type() === type &&
        info.has_attribute('unix::uid') && info.get_attribute_uint32('unix::uid') === 0 &&
        info.has_attribute('unix::mode') && (info.get_attribute_uint32('unix::mode') & 0o022) === 0;
}

function trustedDirectories(directory, query, allowMissing = false) {
    if (!directory)
        return true;
    if (!trustedDirectories(directory.get_parent(), query, allowMissing))
        return false;
    const info = query(directory);
    return (!info && allowMissing) || trusted(info, Gio.FileType.DIRECTORY);
}

function trustedHelper(file, query) {
    let directory = file.get_parent();
    if (!trustedDirectories(directory, query))
        return null;
    let info = query(file);
    if (info?.get_file_type() === Gio.FileType.SYMBOLIC_LINK) {
        const target = info.get_symlink_target();
        if (!info.has_attribute('unix::uid') || info.get_attribute_uint32('unix::uid') !== 0 || !target)
            return null;
        if (GLib.path_is_absolute(target))
            directory = Gio.File.new_for_path('/');
        const components = target.split('/');
        const name = components.pop();
        if (!name || name === '.' || name === '..')
            return null;
        // Check each directory before resolving the next component, including '..'.
        for (const component of components) {
            if (component === '..') {
                directory = directory.get_parent() ?? directory;
            } else if (component && component !== '.') {
                directory = directory.get_child(component);
                if (!trusted(query(directory), Gio.FileType.DIRECTORY))
                    return null;
            }
        }
        file = directory.get_child(name);
        info = query(file);
    }
    return trusted(info, Gio.FileType.REGULAR) && (info.get_attribute_uint32('unix::mode') & 0o111)
        ? file : null;
}

function absolutePath(path) {
    return typeof path === 'string' && !path.includes('\0') && GLib.path_is_absolute(path) &&
        GLib.canonicalize_filename(path, null) === path;
}

function readText(file) {
    return new TextDecoder('utf-8', {fatal: true}).decode(file.load_contents(null)[1]);
}

function packagedHint(extension, paths, pathsInfo, query) {
    const hint = extension.get_child('gdm-helper-path');
    const hintInfo = query(hint);
    if (!pathsInfo && !hintInfo)
        return null;
    if ((pathsInfo && pathsInfo.get_file_type() !== Gio.FileType.REGULAR) ||
        (hintInfo && hintInfo.get_file_type() !== Gio.FileType.REGULAR))
        throw new AdminHelperError();
    const entrypoint = hintInfo ? readText(hint).trim() : JSON.parse(readText(paths)).helper;
    if (!absolutePath(entrypoint))
        throw new AdminHelperError();
    return entrypoint;
}

function resolveHelper(extension, query, defaultEntrypoint, allowUnmarked = false, allowLegacyWifiDirect = false) {
    const extensionPaths = extension.get_child('paths.json');
    let packaged;
    try {
        const extensionPathsInfo = query(extensionPaths);
        packaged = Boolean(extensionPathsInfo);
        const hint = packagedHint(extension, extensionPaths, extensionPathsInfo, query);
        const entrypoint = Gio.File.new_for_path(hint ?? defaultEntrypoint);
        const libexec = entrypoint.get_parent();
        const bundle = libexec.get_child('andromeda');
        const marker = bundle.get_child(BUNDLE_MARKER);
        if (!hint && trustedDirectories(libexec, query, true) &&
            !query(bundle) && !query(entrypoint) && !query(marker))
            return null;
        if (allowLegacyWifiDirect && !hint && trustedDirectories(bundle, query) && !query(entrypoint) &&
            !query(marker) && !query(bundle.get_child('paths.json')) && !query(bundle.get_child('andromeda-admin')) &&
            WIFI_DIRECT_FILES.every(path => trusted(query(bundle.get_child(GLib.path_get_basename(path))),
                Gio.FileType.REGULAR)))
            return {legacyWifiDirect: true};
        const helper = trustedHelper(entrypoint, query);
        if (!helper)
            throw new AdminHelperError();
        const directory = helper.get_parent();
        if (BUNDLE_FILES.some(path => !trusted(query(directory.get_child(GLib.path_get_basename(path))),
            Gio.FileType.REGULAR)))
            throw new AdminHelperError();
        // Older helper bundles have no browser package module yet.
        const browserPackages = query(directory.get_child(GLib.path_get_basename(BROWSER_PACKAGES)));
        if (browserPackages && !trusted(browserPackages, Gio.FileType.REGULAR))
            throw new AdminHelperError();
        const paths = directory.get_child('paths.json');
        const pathsInfo = query(paths);
        if (pathsInfo) {
            if (!trusted(pathsInfo, Gio.FileType.REGULAR))
                throw new AdminHelperError();
            // The installed helper's metadata pins --source. The extension's files
            // only locate the package and can belong to a different checkout.
            const {helper: packagedEntrypoint, extension: source} = JSON.parse(readText(paths));
            if (!absolutePath(packagedEntrypoint) || !absolutePath(source) ||
                (packagedEntrypoint !== entrypoint.get_path() &&
                    !trustedHelper(Gio.File.new_for_path(packagedEntrypoint), query)?.equal(helper)))
                throw new AdminHelperError();
            const packagedExtension = extension.get_path() === source ||
                (hint !== null && !query(extension.get_child(BUNDLE_FILES[0])));
            return {entrypoint: packagedEntrypoint, setupEntrypoint: helper.get_path(), source, directory,
                packagedExtension, hasPackagePaths: packaged, checkoutOwned: false};
        }
        const markerInfo = query(marker);
        const checkoutOwned = trusted(markerInfo, Gio.FileType.REGULAR);
        if (hint || !helper.equal(bundle.get_child('andromeda-admin')) ||
            (!checkoutOwned && (!allowUnmarked || markerInfo)))
            throw new AdminHelperError();
        return {entrypoint: defaultEntrypoint, setupEntrypoint: helper.get_path(), source: extension.get_path(), directory,
            packagedExtension: false, checkoutOwned};
    } catch (error) {
        packaged ??= extensionPaths.query_exists(null);
        throw !packaged && error instanceof AdminHelperError ? error : new AdminHelperError(packaged);
    }
}

export function makeAdminArgv(query) {
    return (extensionPath, action, ...args) => {
        const helper = resolveHelper(Gio.File.new_for_path(extensionPath), query, ENTRYPOINT);
        if (!helper)
            return ['pkexec', action === 'uninstall-session'
                ? `${extensionPath}/helper/andromeda-admin` : `${extensionPath}/gdm-install.sh`, action, ...args];
        if (action === 'uninstall-session')
            return ['pkexec', helper.setupEntrypoint, action, ...args];
        // Give pkexec distinct paths for the setup and greeter policies.
        const entrypoint = action === 'setup' ? helper.setupEntrypoint : helper.entrypoint;
        return ['pkexec', entrypoint, action, ...args, '--source', helper.source];
    };
}

export const adminArgv = makeAdminArgv(queryInfo);

export function wifiDirectAccessAvailable(query = queryInfo) {
    const helper = Gio.File.new_for_path(WIFI_DIRECT_ACCESS);
    if (!trustedDirectories(helper.get_parent(), query))
        return false;
    const info = query(helper);
    return Boolean(trusted(info, Gio.FileType.REGULAR) && (info.get_attribute_uint32('unix::mode') & 0o111));
}

export async function checkPolkitAction(action, cancellable,
    {allowUserInteraction = false, details = {}, allowTemporary = true, bus = Gio.DBus.system} = {}) {
    return new Promise((resolve, reject) => {
        const check = actionDetails => {
            const cancellationId = allowUserInteraction && cancellable ? GLib.uuid_string_random() : '';
            bus.call(POLKIT, AUTHORITY_PATH, AUTHORITY,
                'CheckAuthorization', new GLib.Variant('((sa{sv})sa{ss}us)',
                    [['system-bus-name', {name: new GLib.Variant('s', bus.get_unique_name())}],
                        action, actionDetails, allowUserInteraction ? 1 : 0, cancellationId]),
                new GLib.VariantType('((bba{ss}))'), Gio.DBusCallFlags.NONE,
                allowUserInteraction ? 0x7fffffff : 2000, cancellable, (_bus, result) => {
                    try {
                        const [[authorized, challenge, replyDetails]] = bus.call_finish(result).deep_unpack();
                        const allowed = authorized && !challenge &&
                            (allowTemporary || !('polkit.temporary_authorization_id' in replyDetails));
                        resolve({allowed, registered: true});
                    } catch (error) {
                        const remote = Gio.DBusError.get_remote_error(error);
                        if (remote === `${POLKIT}.Error.Failed` &&
                            error.message.endsWith(`Action ${action} is not registered`)) {
                            resolve({allowed: false, registered: false});
                        } else if (remote === `${POLKIT}.Error.NotAuthorized` &&
                            error.message.endsWith('pass details') && Object.keys(actionDetails).length) {
                            // Polkit reserves dialog details for trusted callers.
                            check({});
                        } else {
                            if (cancellationId && error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)) {
                                bus.call(POLKIT, AUTHORITY_PATH, AUTHORITY, 'CancelCheckAuthorization',
                                    new GLib.Variant('(s)', [cancellationId]), null, Gio.DBusCallFlags.NONE, 2000, null, null);
                            }
                            reject(error);
                        }
                    }
                });
        };
        check(details);
    });
}

export async function updateInstallAvailable(cancellable, {query = queryInfo} = {}) {
    if (isLayered())
        return false;
    const helper = trustedHelper(Gio.File.new_for_path(ENTRYPOINT), query);
    const directory = helper?.get_parent();
    // Meson uses paths.json in place of the checkout bundle's marker.
    if (!directory || !['paths.json', BUNDLE_MARKER].some(name =>
        trusted(query(directory.get_child(name)), Gio.FileType.REGULAR)) ||
        !trustedHelper(Gio.File.new_for_path(UPDATE_WORKER_PATH), query))
        return false;
    const {registered} = await checkPolkitAction(INSTALL_UPDATE_ACTION, cancellable);
    return registered;
}

async function checkWifiDirectAction(action, cancellable) {
    const {allowed, registered} = await checkPolkitAction(action, cancellable, {allowTemporary: false});
    if (!registered)
        throw new Error(`Action ${action} is not registered`);
    return allowed;
}

export function wifiDirectAllowed(cancellable) {
    return checkWifiDirectAction(WIFI_DIRECT_ACTION, cancellable);
}

export function wifiDirectGrantPresent(cancellable) {
    return checkWifiDirectAction(`${WIFI_DIRECT_ACTION}-grant-present`, cancellable);
}

export function wifiDirectCleanupPending() {
    return trusted(queryInfo(Gio.File.new_for_path(WIFI_DIRECT_CLEANUP_PENDING)), Gio.FileType.REGULAR);
}

export function watchWifiDirectAccess(changed) {
    const bus = Gio.DBus.system;
    const signal = bus.signal_subscribe(POLKIT, AUTHORITY, 'Changed', AUTHORITY_PATH, null,
        Gio.DBusSignalFlags.NONE, changed);
    let monitor;
    let monitorSignal;
    try {
        monitor = Gio.File.new_for_path(WIFI_DIRECT_CLEANUP_PENDING).monitor_file(Gio.FileMonitorFlags.NONE, null);
        monitorSignal = monitor.connect('changed', changed);
    } catch {
        // The next page map can still refresh the cleanup status.
    }
    return () => {
        bus.signal_unsubscribe(signal);
        if (monitorSignal)
            monitor.disconnect(monitorSignal);
        monitor?.cancel();
    };
}

export function wifiDirectAccessArgv(extensionPath, allowed, status,
    {available = wifiDirectAccessAvailable(), admin = adminArgv} = {}) {
    if (allowed && !status)
        throw new Error(WIFI_DIRECT_STATUS_UNAVAILABLE);
    if (allowed && status.manualInstall)
        throw new Error(WIFI_DIRECT_MANUAL_INSTALL);
    if (allowed && status.packageReason === WIFI_DIRECT_PACKAGE_REQUIRED)
        throw new Error(status.reason ?? status.packageReason);
    if (!allowed || status.legacyWifiDirect || (available && status.installed && status.dropIn)) {
        if (!available)
            throw new Error('The Swoop Share Wi-Fi Direct helper is unavailable');
        return ['/usr/bin/pkexec', WIFI_DIRECT_ACCESS, allowed ? 'grant' : 'revoke'];
    }
    if (status.packageReason)
        throw new Error(status.packageReason);
    if (status.installed && !status.dropIn && !status.dropInRestore)
        throw new Error(WIFI_DIRECT_MANUAL_INSTALL);
    return admin(extensionPath, 'wifi-direct-install');
}

async function readWifiDirectStatus(helper, cancellable) {
    return JSON.parse(await runWifiDirectCommand([helper, 'status', '--json'], cancellable, {probe: true})).wifiDirect;
}

export async function setupAdminStatus(extensionPath, cancellable) {
    const argv = adminArgv(extensionPath, 'status', '--json').slice(1);
    return JSON.parse(await runWifiDirectCommand(argv, cancellable, {probe: true}));
}

async function readWifiDirectVersion(helper, cancellable, {optional = false} = {}) {
    try {
        const output = (await runWifiDirectCommand([helper, 'version'], cancellable, {probe: true})).trim();
        const version = /^[0-9]+$/.test(output) ? Number(output) : NaN;
        if (!Number.isSafeInteger(version))
            throw new Error('The Swoop Share Wi-Fi Direct helper returned an invalid version');
        return version;
    } catch (error) {
        if (!optional || cancellable?.is_cancelled())
            throw error;
        return null;
    }
}

function wifiDirectBundleInstallable() {
    if (isAtomic())
        return false;
    try {
        return !Gio.File.new_for_path('/usr').query_filesystem_info('filesystem::readonly', null)
            .get_attribute_boolean('filesystem::readonly');
    } catch {
        return false;
    }
}

function wifiDirectDropInAbsent(queryDropIn) {
    try {
        return queryDropIn(Gio.File.new_for_path(WIFI_DIRECT_DROP_IN)) === null;
    } catch {
        return false;
    }
}

export async function wifiDirectStatus(extensionPath, cancellable,
    {query = queryInfo, queryDropIn = queryInfo, readStatus = readWifiDirectStatus, readVersion = readWifiDirectVersion,
        bundleInstallable = wifiDirectBundleInstallable} = {}) {
    const extension = Gio.File.new_for_path(extensionPath);
    const helper = resolveHelper(extension, query, ENTRYPOINT, false, true);
    const checkout = extension.get_child(WIFI_DIRECT_FILES[0]);
    const checkoutNewer = async version => query(checkout)?.get_file_type() === Gio.FileType.REGULAR &&
        await readVersion(checkout.get_path(), cancellable) > (version ?? 0);
    if (helper?.legacyWifiDirect) {
        const helperVersion = await readVersion(WIFI_DIRECT_HELPER, cancellable, {optional: true});
        const current = helperVersion !== null && wifiDirectAccessAvailable(query) && !await checkoutNewer(helperVersion);
        const packageReason = !current && !bundleInstallable() ? WIFI_DIRECT_PACKAGE_REQUIRED : null;
        return {installed: true, helperVersion, legacyWifiDirect: current, manualInstall: !current && !packageReason,
            packageReason, reason: packageReason ?? WIFI_DIRECT_MANUAL_INSTALL};
    }
    const status = await readStatus(helper?.entrypoint ?? extension.get_child(BUNDLE_FILES[0]).get_path(), cancellable);
    const packageOwned = helper && !helper.checkoutOwned;
    if (status === undefined && packageOwned)
        return {packageReason: WIFI_DIRECT_PACKAGE_UPDATE, reason: WIFI_DIRECT_PACKAGE_UPDATE};
    if (typeof status?.installed !== 'boolean')
        throw new Error(WIFI_DIRECT_STATUS_UNAVAILABLE);
    if (!helper) {
        const packageReason = (status.bundleInstallable ?? bundleInstallable()) ? null : WIFI_DIRECT_PACKAGE_REQUIRED;
        return {...status, packageReason, reason: packageReason ?? status.reason};
    }
    if (packageOwned && helper.packagedExtension && status.installed && status.dropIn === false &&
        status.optionalSetupGrant === true && wifiDirectDropInAbsent(queryDropIn))
        return {...status, manualInstall: false, packageReason: null, dropInRestore: true};
    const incomplete = !status.installed || !status.dropIn;
    const outdated = !incomplete && !helper.packagedExtension && await checkoutNewer(status.helperVersion);
    const checkoutInstall = !packageOwned && (incomplete || outdated);
    const manualInstall = checkoutInstall && (status.bundleInstallable ?? bundleInstallable());
    const packageReason = packageOwned && outdated ? WIFI_DIRECT_PACKAGE_UPDATE
        : (packageOwned && incomplete) || (checkoutInstall && !manualInstall) ? WIFI_DIRECT_PACKAGE_REQUIRED : null;
    const reason = incomplete && helper.hasPackagePaths ? WIFI_DIRECT_PACKAGE_REPAIR
        : packageReason ?? (manualInstall || !status.optionalSetupGrant
        ? packageOwned ? WIFI_DIRECT_PACKAGE_UPDATE : WIFI_DIRECT_MANUAL_INSTALL : status.reason);
    return {...status, manualInstall, packageReason, reason};
}

async function waitForGrantPolicyRetry(cancellable) {
    let timer;
    let signal;
    await new Promise(resolve => {
        timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, WIFI_DIRECT_GRANT_RETRY_MS, () => {
            timer = 0;
            resolve();
            return GLib.SOURCE_REMOVE;
        });
        signal = cancellable.connect(() => resolve());
    });
    if (timer)
        GLib.source_remove(timer);
    if (signal)
        cancellable.disconnect(signal);
}

async function waitForWifiDirectGrant(cancellable) {
    const wait = new Gio.Cancellable();
    const signal = cancellable?.connect(() => wait.cancel());
    let timeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, WIFI_DIRECT_GRANT_WAIT_MS, () => {
        timeout = 0;
        wait.cancel();
        return GLib.SOURCE_REMOVE;
    });
    try {
        const bus = await new Promise((resolve, reject) => Gio.bus_get(Gio.BusType.SYSTEM, wait, (_source, result) => {
            try {
                resolve(Gio.bus_get_finish(result));
            } catch (error) {
                reject(error);
            }
        }));
        const locale = new GLib.Variant('(s)', ['']);
        const replyType = new GLib.VariantType('(a(ssssssuuua{ss}))');
        while (true) {
            wait.set_error_if_cancelled();
            const [actions] = await new Promise((resolve, reject) => bus.call(POLKIT, AUTHORITY_PATH, AUTHORITY,
                'EnumerateActions', locale, replyType, Gio.DBusCallFlags.NONE, WIFI_DIRECT_GRANT_WAIT_MS, wait,
                (connection, result) => {
                    try {
                        resolve(connection.call_finish(result).deep_unpack());
                    } catch (error) {
                        reject(error);
                    }
                }));
            wait.set_error_if_cancelled();
            const annotations = actions.find(([id]) => id === `${WIFI_DIRECT_ACTION}-grant`)?.at(-1);
            if (annotations?.['org.freedesktop.policykit.exec.path'] === WIFI_DIRECT_ACCESS &&
                annotations['org.freedesktop.policykit.exec.argv1'] === 'grant')
                return;
            await waitForGrantPolicyRetry(wait);
        }
    } catch (error) {
        cancellable?.set_error_if_cancelled();
        throw new Error('Polkit could not confirm the Swoop Share Wi-Fi Direct permission prompt. Try again.', {cause: error});
    } finally {
        if (timeout)
            GLib.source_remove(timeout);
        if (signal)
            cancellable.disconnect(signal);
    }
}

export async function changeWifiDirectAccess(allowed, cancellable, extensionPath, status,
    {run = runWifiDirectCommand, available = wifiDirectAccessAvailable, admin = adminArgv} = {}) {
    cancellable?.set_error_if_cancelled();
    let argv = wifiDirectAccessArgv(extensionPath, allowed, status, {available: available(), admin});
    if (argv.includes('wifi-direct-install')) {
        await run(argv, cancellable);
        cancellable?.set_error_if_cancelled();
        if (!available())
            throw new Error('The Swoop Share Wi-Fi Direct helper is unavailable');
        argv = wifiDirectAccessArgv(extensionPath, true, {installed: true, dropIn: true}, {available: true});
    }
    if (allowed)
        await waitForWifiDirectGrant(cancellable);
    cancellable?.set_error_if_cancelled();
    return run(argv, cancellable, {revoke: !allowed});
}

function runWifiDirectCommand(argv, cancellable, {revoke = false, probe = false} = {}) {
    return new Promise((resolve, reject) => {
        const process = Gio.Subprocess.new(argv,
            Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE);
        let wait = cancellable;
        let signal = 0;
        let timeout = 0;
        if (probe) {
            wait = new Gio.Cancellable();
            const stop = () => {
                process.force_exit();
                wait.cancel();
            };
            signal = cancellable?.connect(stop);
            timeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 5000, () => {
                timeout = 0;
                stop();
                reject(new Error('The Swoop Share Wi-Fi Direct status check timed out'));
                return GLib.SOURCE_REMOVE;
            });
        }
        process.communicate_utf8_async(null, wait, (_process, result) => {
            if (signal)
                cancellable.disconnect(signal);
            if (timeout)
                GLib.source_remove(timeout);
            try {
                const [, stdout, stderr] = process.communicate_utf8_finish(result);
                if (revoke && process.get_if_exited() && stdout.startsWith('grant-removed\n')) {
                    const code = process.get_exit_status();
                    if (code === 0 || code === 2 || code === 3) {
                        resolve({cleanupPending: code !== 0,
                            message: stderr.trim() || 'Swoop Share permission was revoked. Wi-Fi link removed.'});
                        return;
                    }
                }
                if (!process.get_successful())
                    throw new Error(stderr?.trim() ||
                        (probe ? WIFI_DIRECT_STATUS_UNAVAILABLE : 'Could not change Swoop Share permission'));
                resolve(stdout);
            } catch (error) {
                reject(error);
            }
        });
    });
}

function fileContents(file, cancellable) {
    return new Promise(resolve => file.load_contents_async(cancellable, (_file, result) => {
        try {
            const [, bytes] = file.load_contents_finish(result);
            resolve(bytes);
        } catch {
            resolve(null);
        }
    }));
}

async function fileHash(file, cancellable) {
    const bytes = await fileContents(file, cancellable);
    return bytes && GLib.compute_checksum_for_data(GLib.ChecksumType.SHA256, bytes);
}

async function policyMatches(extension, helper, installedPolicy, cancellable) {
    const [original, installed] = await Promise.all([
        fileContents(extension.get_child(`helper/${POLICY_NAME}`), cancellable),
        fileContents(installedPolicy, cancellable),
    ]);
    if (!original || !installed)
        return false;
    // Match packaging/policy.py's XML escaping and newline normalization.
    const escape = path => path.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
    const decoder = new TextDecoder('utf-8', {ignoreBOM: true});
    return decoder.decode(original).replace(/\r\n?/g, '\n')
        .replaceAll(`>${SETUP_ENTRYPOINT}</annotate>`, () => `>${escape(helper.setupEntrypoint)}</annotate>`)
        .replaceAll(`>${ENTRYPOINT}</annotate>`, () => `>${escape(helper.entrypoint)}</annotate>`) === decoder.decode(installed);
}

export async function adminHelperUpdateNotice(extensionPath, cancellable = null,
    {query = queryInfo, entrypoint = ENTRYPOINT, policy = POLICY_PATH} = {}) {
    if (cancellable?.is_cancelled())
        return null;
    const extension = Gio.File.new_for_path(extensionPath);
    // Reading the trusted bundle for comparison does not require knowing its --source.
    const helper = resolveHelper(extension, query, entrypoint, true);
    // The package owns both versions of the helper files and omits the checkout layout.
    if (!helper || helper.packagedExtension)
        return null;
    const fileMatches = [...BUNDLE_FILES, BROWSER_PACKAGES, UPDATE_WORKER, ...WIFI_DIRECT_FILES].map(async path => {
        const original = extension.get_child(path);
        const [checkout, installed] = await Promise.all([
            fileHash(original, cancellable),
            fileHash(helper.directory.get_child(original.get_basename()), cancellable),
        ]);
        return checkout !== null && checkout === installed;
    });
    const matches = await Promise.all([...fileMatches,
        policyMatches(extension, helper, Gio.File.new_for_path(policy), cancellable)]);
    if (cancellable?.is_cancelled() || !matches.includes(false))
        return null;
    return helper.checkoutOwned
        ? 'Login screen helper is out of date. Run sudo ./gdm-install.sh in the extension folder to update it.'
        : 'Login screen helper is out of date. Update the Andromeda package to update it.';
}
