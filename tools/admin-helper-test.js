// Shell-free checks for the administrator helper selector.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {AdminHelperError, adminHelperUpdateNotice, changeWifiDirectAccess, INSTALL_UPDATE_ACTION, makeAdminArgv,
    updateInstallAvailable, wifiDirectAccessArgv, wifiDirectAllowed, wifiDirectGrantPresent, wifiDirectStatus,
    WIFI_DIRECT_PACKAGE_REQUIRED} from '../lib/adminHelper.js';

const assert = (condition, message) => { if (!condition) throw new Error(message); };
const {DIRECTORY, REGULAR, SYMBOLIC_LINK} = Gio.FileType;
const entrypoint = '/usr/libexec/andromeda-admin';
const bundle = '/usr/libexec/andromeda';
const marker = '.andromeda-helper-installed';
const executable = `${bundle}/andromeda-admin`;
const checkout = '/home/user/Andromeda checkout';
const action = ['setup', '--login', '--packages=sshfs', 'hide-volume=false'];
const installed = ['pkexec', executable, ...action, '--source', checkout];
const directory = {type: DIRECTORY, mode: 0o755};
const program = {type: REGULAR, mode: 0o755};
const regular = {type: REGULAR, mode: 0o644};
const symlink = {type: SYMBOLIC_LINK, mode: 0o777, target: 'andromeda/andromeda-admin'};
const files = ['helper/andromeda-admin', 'helper/treehash.py', 'helper/verify.py', 'helper/browser_packages.py',
    'helper/andromeda-update', 'tools/install-greeter-assets.js', 'lib/greeterTheme.js'];
const wifiFiles = ['helper/andromeda-wifi-direct', 'helper/49-andromeda-wifi-direct.rules',
    'helper/andromeda-wifi-direct-access'];
const defaults = new Map([['/', directory], ['/usr', directory], ['/usr/libexec', directory],
    [entrypoint, symlink], [bundle, directory], [executable, program], [`${bundle}/${marker}`, regular],
    ...files.slice(1).map(path => [`${bundle}/${GLib.path_get_basename(path)}`, regular])]);
const entries = new Map(defaults);
const query = (file, metadata = entries) => {
    const entry = metadata.get(file.get_path());
    if (!entry)
        return null;
    const info = new Gio.FileInfo();
    info.set_file_type(entry.type);
    info.set_attribute_uint32('unix::uid', entry.uid ?? 0);
    info.set_attribute_uint32('unix::mode', entry.mode);
    if (entry.target)
        info.set_symlink_target(entry.target);
    return info;
};
const adminArgv = makeAdminArgv(query);
{
    const helper = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().get_child('helper');
    const policy = new TextDecoder().decode(helper.get_child('io.github.kentallenduke.Andromeda.policy').load_contents(null)[1]);
    const action = policy.match(/<action id="io\.github\.kentallenduke\.Andromeda\.packages-install">([\s\S]*?)<\/action>/)?.[1];
    assert(action?.includes('<allow_active>auth_admin</allow_active>') &&
        action.includes('Authentication is required to install system packages that Andromeda\'s features need') &&
        action.includes(`key="org.freedesktop.policykit.exec.path">${executable}</annotate>`) &&
        action.includes('key="org.freedesktop.policykit.exec.argv1">packages-install</annotate>'),
    'Package installation has its own administrator authorization');
    assert(adminArgv(checkout, 'packages-install', 'vulkan').join('|') ===
        ['pkexec', executable, 'packages-install', 'vulkan', '--source', checkout].join('|'),
    'Vulkan uses the trusted packages-install action');
    const script = new TextDecoder().decode(helper.get_child('andromeda-admin').load_contents(null)[1]);
    assert(script.includes("'dnf': ['vulkan-loader', 'mesa-vulkan-drivers', 'libgomp']") &&
        script.includes("'apt-get': ['libvulkan1', 'mesa-vulkan-drivers', 'libgomp1']") &&
        script.includes("'pacman': ['vulkan-icd-loader', 'vulkan-radeon', 'vulkan-intel', 'gcc-libs']"),
    'The package map uses the supported Vulkan packages');
}
const accessOptions = {available: true, admin: adminArgv};
const ready = {installed: true, dropIn: true, helperVersion: 7, bundleInstallable: true, optionalSetupGrant: true, reason: null};
const manual = 'Run sudo tools/install-wifi-direct.sh in the Andromeda folder';
const check = (expected, label, source = checkout) => assert(JSON.stringify(adminArgv(source, ...action)) ===
    JSON.stringify(expected), label);
const setupRetries = [
    ['setup', '--login', 'hide-volume=false'],
    ['setup', '--packages=chromium', '--plymouth', 'hide-volume=false'],
    ['setup', '--firewall=phone,share', 'hide-volume=false'],
];
for (const retry of setupRetries)
    assert(adminArgv(checkout, ...retry).join('|') === ['pkexec', executable, ...retry, '--source', checkout].join('|'),
        'A setup report retry uses the trusted helper with only the requested steps');
const repair = 'Login screen helper is damaged. Run sudo ./gdm-install.sh in the extension folder to repair it.';
const packageRepair = "Andromeda's system helper is damaged. Reinstall Andromeda to repair it.";
const fastTransfersRepair = 'Reinstall Andromeda to repair fast transfers';
const checkoutUpdate = 'Login screen helper is out of date. Run sudo ./gdm-install.sh in the extension folder to update it.';
const packageUpdate = 'Login screen helper is out of date. Update the Andromeda package to update it.';
function rejected(label, source = checkout, args = action, message = repair, select = adminArgv) {
    try {
        select(source, ...args);
    } catch (error) {
        assert(error instanceof AdminHelperError && error.message === message, label);
        return;
    }
    throw new Error(label);
}

{
    const dbus = Gio.DBus;
    let policyResult;
    let requestedAction;
    Gio.DBus = {system: {
        get_unique_name: () => ':1.12',
        call(_name, _path, _iface, method, parameters, _replyType, _flags, _timeout, _cancellable, callback) {
            const [, action, , flags] = parameters.deep_unpack();
            assert(method === 'CheckAuthorization' && flags === 0, 'Query polkit policy without prompting');
            requestedAction = action;
            callback(this, policyResult);
        },
        call_finish(result) {
            if (result instanceof GLib.Error)
                throw result;
            return new GLib.Variant('((bba{ss}))', [result]);
        },
    }};
    try {
        for (const [checkAction, suffix] of [[wifiDirectAllowed, ''], [wifiDirectGrantPresent, '-grant-present']]) {
            const action = `io.github.kentallenduke.Andromeda.wifi-direct${suffix}`;
            const message = `Action ${action} is not registered`;
            policyResult = Gio.DBusError.new_for_dbus_error('org.freedesktop.PolicyKit1.Error.Failed', message);
            const error = await checkAction(null).catch(failure => failure);
            assert(requestedAction === action && error instanceof Error && error.message.endsWith(message),
                'Surface polkit’s unregistered action message to preferences');
            policyResult = [false, false, {}];
            assert(await checkAction(null) === false, 'A registered denial resolves false');
            policyResult = [true, false, {'polkit.temporary_authorization_id': 'temporary'}];
            assert(await checkAction(null) === false, 'Temporary authorization does not count as Wi-Fi Direct access');
            policyResult = [true, false, {}];
            assert(await checkAction(null) === true, 'A registered grant resolves true');
        }
        const updateFiles = new Map(defaults);
        const updateWorker = `${bundle}/andromeda-update`;
        updateFiles.set(updateWorker, program);
        const available = () => updateInstallAvailable(null, {query: file => query(file, updateFiles)});
        policyResult = Gio.DBusError.new_for_dbus_error('org.freedesktop.PolicyKit1.Error.Failed',
            `Action ${INSTALL_UPDATE_ACTION} is not registered`);
        assert(!await available() && requestedAction === INSTALL_UPDATE_ACTION, 'Require a registered update action');
        policyResult = [false, true, {}];
        assert(await available(), 'The update action can require authentication');
        updateFiles.delete(`${bundle}/${marker}`);
        assert(!await available(), 'Require a trusted installation marker');
        updateFiles.set(`${bundle}/paths.json`, regular);
        assert(await available(), 'A packaged helper uses its Meson metadata as the marker');
        updateFiles.set(updateWorker, regular);
        assert(!await available(), 'Require an executable worker');
    } finally {
        Gio.DBus = dbus;
    }
}

check(installed, 'Use the root-owned bundle through its symlink');
const wifiActions = [['setup', '--login', '--wifi-direct']];
const adminActions = [action, ...wifiActions, ['wifi-direct-install'], ['packages-install', 'sshfs'],
    ['firewall-allow', 'phone', 'share'],
    ['install'], ['remove'], ['uninstall'], ['configure'], ['plymouth-enable'], ['plymouth-disable'], ['purge'], ['status', '--json']];
for (const args of adminActions)
    assert(adminArgv(checkout, ...args).join('|') === ['pkexec', executable, ...args, '--source', checkout].join('|'),
        `Use the helper executable for ${args.join(' ')} from a checkout`);
{
    // Every pkexec call matches exactly one action with its own message. pkexec 127 resolves the
    // program's symlinks before it compares exec.path; older versions compare the path as given.
    const repo = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
    const text = path => new TextDecoder().decode(repo.get_child(path).load_contents(null)[1]);
    const policyActions = [...text('helper/io.github.kentallenduke.Andromeda.policy')
        .matchAll(/<action id="([^"]+)">([\s\S]*?)<\/action>/g)].map(([, id, body]) => ({
        id,
        message: body.match(/<message>([^<]*)<\/message>/)?.[1] ?? '',
        path: body.match(/policykit\.exec\.path">([^<]+)</)?.[1] ?? null,
        argv1: body.match(/policykit\.exec\.argv1">([^<]+)</)?.[1] ?? null,
    }));
    const matching = (path, verb) => policyActions.filter(entry => entry.path === path &&
        (entry.argv1 === null || entry.argv1 === verb)).map(entry => entry.id);
    const sources = [];
    const walk = dir => {
        const children = dir.enumerate_children('standard::name,standard::type', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
        for (const child of children) {
            const name = child.get_name();
            if (child.get_file_type() === DIRECTORY && !['.git', 'connect', 'docs', 'node_modules', 'tools'].includes(name))
                walk(dir.get_child(name));
            else if (child.get_file_type() === REGULAR && name.endsWith('.js'))
                sources.push(dir.get_child(name));
        }
        children.close(null);
    };
    walk(repo);
    const calls = [];
    for (const file of sources) {
        const source = new TextDecoder().decode(file.load_contents(null)[1]);
        // run('configure') and run(enabled ? 'install' : 'remove') in the login screen rows.
        const runs = [...source.matchAll(/\brun\(([^)]*)\)/g)]
            .flatMap(match => [...match[1].matchAll(/'([a-z-]+)'/g)].map(literal => literal[1]));
        for (const line of source.split('\n')) {
            const call = line.match(/\b(?:adminArgv|admin)\([^,]+,\s*(.*)/);
            if (!call || line.includes('.slice(1)') || /function|=>/.test(line.slice(0, call.index)))
                continue;
            const literal = call[1].match(/^'([a-z-]+)'/);
            const verbs = literal ? [literal[1]] : [...call[1].matchAll(/'([a-z-]+)'/g)].map(match => match[1]);
            assert(verbs.length || (/^action\b/.test(call[1]) && runs.length),
                `Know the commands of the pkexec call in ${file.get_basename()}: ${line.trim()}`);
            for (const verb of verbs.length ? verbs : runs)
                calls.push({verb, argv: adminArgv(checkout, verb)});
        }
        if (source.includes("'/usr/bin/pkexec', WIFI_DIRECT_ACCESS")) {
            for (const status of [ready, {...ready, installed: false}])
                calls.push(...[true, false].map(allowed => wifiDirectAccessArgv(checkout, allowed, status, accessOptions))
                    .filter(argv => argv[0] === '/usr/bin/pkexec').map(argv => ({verb: argv[2], argv})));
        }
    }
    for (const [, path, verb] of text('helper/andromeda-update').matchAll(/\['pkexec', '([^']+)', '([^']+)'\]/g))
        calls.push({verb, argv: ['pkexec', path, verb]});
    // Spec 07 Rev 52 and the earlier per-command actions: the action and message each command must show.
    const prefix = 'io.github.kentallenduke.Andromeda';
    const required = 'Authentication is required to';
    const expected = {
        'setup': ['setup', `${required} set up Andromeda, including the login screen, required apps and Swoop Share Wi-Fi Direct access`],
        'packages-install': ['packages-install', `${required} install system packages that Andromeda's features need`],
        'uninstall-session': ['uninstall', `${required} uninstall Andromeda`],
        'purge': ['purge', `${required} uninstall Andromeda`],
        'install': ['login-screen-install', `${required} show Andromeda on the login screen`],
        'configure': ['login-screen', `${required} update the login screen`],
        'remove': ['login-screen-remove', `${required} restore the stock login screen`],
        'plymouth-enable': ['boot-animation-on', `${required} turn on the boot animation`],
        'plymouth-disable': ['boot-animation-off', `${required} turn off the boot animation`],
        'firewall-allow': ['firewall', `${required} open the firewall for Phone Link and Swoop Share`],
        'wifi-direct-install': ['wifi-direct-install', `${required} set up fast Swoop Share transfers`],
        'grant': ['wifi-direct-grant', 'Allow fast Quick Share transfers without shared Wi-Fi'],
        'revoke': ['wifi-direct-revoke', 'Revoke permission for fast Quick Share transfers without shared Wi-Fi'],
        'install-update': ['install-update', `${required} install the Andromeda update`],
    };
    const verbs = new Set(calls.map(call => call.verb));
    for (const verb of Object.keys(expected))
        assert(verbs.has(verb), `Find the pkexec call for ${verb} in the sources`);
    for (const {verb, argv} of calls) {
        assert(argv[2] === verb, `pkexec receives ${verb} as its command, not ${argv[2]}`);
        const resolved = argv[1] === entrypoint ? executable : argv[1];
        const given = matching(argv[1], verb);
        const actual = matching(resolved, verb);
        assert(given.length === 1 && actual.length === 1 && given[0] === actual[0],
            `pkexec ${argv[1]} ${verb} matches exactly one policy action (as given: ${given}; resolved: ${actual})`);
        assert(verb in expected && actual[0] === `${prefix}.${expected[verb][0]}`,
            `pkexec ${verb} uses the ${expected[verb]?.[0]} action, not ${actual[0]}`);
        assert(policyActions.find(entry => entry.id === actual[0]).message === expected[verb][1],
            `pkexec ${verb} shows its own message`);
    }
}
assert(wifiDirectAccessArgv(checkout, true, ready, accessOptions).join('|') ===
    '/usr/bin/pkexec|/usr/libexec/andromeda/andromeda-wifi-direct-access|grant',
    'Allow uses the direct grant when all Wi-Fi Direct pieces are present');
assert(wifiDirectAccessArgv(checkout, false, null, accessOptions).join('|') ===
    '/usr/bin/pkexec|/usr/libexec/andromeda/andromeda-wifi-direct-access|revoke',
    'Revoke keeps its existing helper even if the drop-in has been removed');
const checkoutHelper = `${checkout}/helper/andromeda-wifi-direct`;
entries.set(checkoutHelper, program);
const probe = (shippedVersion, system, installedPath = entrypoint) => wifiDirectStatus(checkout, null, {
    query,
    readStatus: async path => {
        assert(path === installedPath, 'Read installed status only from the system entry point');
        return system;
    },
    readVersion: async path => {
        assert(path === checkoutHelper, 'Read checkout version only for the comparison');
        return shippedVersion;
    },
});
const current = await probe(7, ready);
assert(!current.manualInstall && !current.reason, 'A current checkout bundle is ready for setup');
const currentReadOnly = await probe(7, {...ready, bundleInstallable: false});
assert(!currentReadOnly.manualInstall && !currentReadOnly.reason, 'A current bundle remains usable on read-only /usr');
const strictSetup = await probe(7, {...ready, optionalSetupGrant: undefined});
assert(!strictSetup.manualInstall && strictSetup.reason === manual,
    'Setup skips an admin helper without optional grants while Allow can still use it');
const outdated = await probe(8, ready);
assert(outdated.manualInstall && outdated.reason === manual && outdated.helperVersion === 7,
    'A newer checkout produces manual instructions and leaves the installed version intact');
function refusedGrant(status, available, reason = manual, source = checkout) {
    try {
        wifiDirectAccessArgv(source, true, status, {...accessOptions, available});
    } catch (error) {
        assert(error.message === reason, 'A blocked grant gives the reason');
        return;
    }
    throw new Error('A blocked grant must not make any administrator argv');
}
refusedGrant(outdated, true);
refusedGrant(null, true, 'The Swoop Share Wi-Fi Direct status is unavailable');
const missing = {...ready, installed: false, dropIn: false, helperVersion: null};
const incomplete = await probe(null, missing);
assert(incomplete.manualInstall && incomplete.reason === manual, 'An incomplete installed bundle needs the manual installer');
refusedGrant(incomplete, false);
const missingDropIn = {...ready, dropIn: false};
const dropInStatus = await probe(7, missingDropIn);
assert(dropInStatus.manualInstall && dropInStatus.reason === manual, 'A missing drop-in needs the manual installer');
refusedGrant(dropInStatus, true);
refusedGrant(missingDropIn, true);
for (const [version, status] of [[7, missing], [7, missingDropIn], [8, ready]]) {
    const readOnly = await probe(version, {...status, bundleInstallable: false});
    assert(!readOnly.manualInstall && readOnly.reason === WIFI_DIRECT_PACKAGE_REQUIRED &&
        readOnly.packageReason === WIFI_DIRECT_PACKAGE_REQUIRED, 'A missing or outdated bundle on read-only /usr needs the package');
    refusedGrant(readOnly, true, WIFI_DIRECT_PACKAGE_REQUIRED);
}
for (const [path, info] of [
    [entrypoint, {...symlink, uid: 1000}],
    [entrypoint, program],
    [entrypoint, null],
    [executable, {...program, uid: 1000}],
    [executable, {...program, mode: 0o775}],
    [executable, regular],
    [executable, directory],
    [executable, {...symlink, target: '/usr/libexec/other-helper'}],
    [executable, null],
    [`${bundle}/treehash.py`, null],
    [`${bundle}/verify.py`, {...regular, mode: 0o664}],
    [`${bundle}/${marker}`, null],
    [`${bundle}/${marker}`, {...symlink, target: 'missing'}],
    [`${bundle}/${marker}`, {...regular, uid: 1000}],
    [bundle, {...directory, uid: 1000}],
    [bundle, {...directory, mode: 0o757}],
    [bundle, {...symlink, target: '/usr/libexec/other-bundle'}],
    ['/usr/libexec', {...directory, mode: 0o775}],
    ['/', {...directory, uid: 1000}],
]) {
    entries.set(path, info);
    rejected(`Refuse a prompt for an untrusted or incomplete helper at ${path} (${JSON.stringify(info)})`);
    entries.set(path, defaults.get(path));
}
entries.set(entrypoint, {...symlink, target: '/usr/libexec/andromeda/andromeda-admin'});
check(installed, 'Follow an absolute symlink once');
entries.set('/usr/libexec/untrusted', {...directory, uid: 1000});
entries.set(entrypoint, {...symlink, target: 'untrusted/../andromeda/andromeda-admin'});
rejected('Check directories traversed before a parent component');

for (const path of defaults.keys()) {
    if (path === entrypoint || path.startsWith(`${bundle}/`))
        entries.delete(path);
}
for (const path of wifiFiles)
    entries.set(`${bundle}/${GLib.path_get_basename(path)}`, path.endsWith('.rules') ? regular : program);
for (const args of adminActions)
    rejected('A legacy Wi-Fi-only bundle must never bootstrap the checkout', checkout, args);
const legacy = shippedVersion => wifiDirectStatus(checkout, null, {
    query,
    readStatus: () => { throw new Error('A legacy bundle has no admin status command'); },
    readVersion: async path => {
        if (path === `${bundle}/andromeda-wifi-direct`)
            return 7;
        assert(path === checkoutHelper, 'Read the checkout version for comparison only');
        return shippedVersion;
    },
    bundleInstallable: () => true,
});
const currentLegacy = await legacy(7);
assert(!currentLegacy.manualInstall && currentLegacy.reason === manual &&
    wifiDirectAccessArgv(checkout, true, currentLegacy, accessOptions).join('|') ===
        '/usr/bin/pkexec|/usr/libexec/andromeda/andromeda-wifi-direct-access|grant',
    'A current legacy bundle permits Allow through the access helper and omits setup');
const olderLegacy = await legacy(8);
assert(olderLegacy.manualInstall && olderLegacy.reason === manual, 'A legacy helper upgrade needs the manual installer');
refusedGrant(olderLegacy, true);
for (const path of wifiFiles)
    entries.delete(`${bundle}/${GLib.path_get_basename(path)}`);
entries.delete(bundle);
for (const args of adminActions)
    assert(adminArgv(checkout, ...args).join('|') === ['pkexec', `${checkout}/gdm-install.sh`, ...args].join('|'),
        `A fresh checkout can bootstrap ${args.join(' ')}`);
for (const retry of setupRetries)
    assert(adminArgv(checkout, ...retry).join('|') === ['pkexec', `${checkout}/gdm-install.sh`, ...retry].join('|'),
        'A setup retry after canceled authentication preserves the selected steps when bootstrapping');
const firstInstall = (bundleInstallable, reason = null) => wifiDirectStatus(checkout, null, {
    query,
    readStatus: async path => {
        assert(path === `${checkout}/helper/andromeda-admin`, 'Read fresh checkout status without pkexec');
        return {...missing, bundleInstallable, reason};
    },
    readVersion: () => { throw new Error('A first install does not need a version comparison'); },
});
const fresh = await firstInstall(true);
assert(!fresh.manualInstall && !fresh.reason, 'Setup offers Wi-Fi Direct on a fresh checkout with writable /usr');
assert(wifiDirectAccessArgv(checkout, true, fresh, {...accessOptions, available: false}).join('|') ===
    ['pkexec', `${checkout}/gdm-install.sh`, 'wifi-direct-install'].join('|'),
    'Allow can install the Wi-Fi Direct helper without granting permission');
{
    const busGet = Gio.bus_get;
    const busGetFinish = Gio.bus_get_finish;
    const accessPath = '/usr/libexec/andromeda/andromeda-wifi-direct-access';
    const grantAction = 'io.github.kentallenduke.Andromeda.wifi-direct-grant';
    const policies = (path, verb) => [[grantAction, '', '', '', '', '', 0, 0, 3, {
        'org.freedesktop.policykit.exec.path': path, 'org.freedesktop.policykit.exec.argv1': verb,
    }]];
    let describe;
    const bus = {
        call(name, path, iface, method, _locale, _replyType, _flags, _timeout, _cancellable, callback) {
            assert(name === 'org.freedesktop.PolicyKit1' && path === '/org/freedesktop/PolicyKit1/Authority' &&
                iface === 'org.freedesktop.PolicyKit1.Authority' && method === 'EnumerateActions',
            'Read the registered grant action and its annotations from Polkit');
            callback(this, describe());
        },
        call_finish: actions => new GLib.Variant('(a(ssssssuuua{ss}))', [actions]),
    };
    Gio.bus_get = (type, _cancellable, callback) => {
        assert(type === Gio.BusType.SYSTEM, 'Use the system bus for the grant policy');
        callback(null, bus);
    };
    Gio.bus_get_finish = result => result;
    try {
        for (const mode of ['ready', 'cancel-install', 'cancel-policy', 'timeout']) {
            const cancellable = new Gio.Cancellable();
            const commands = [];
            const checks = [];
            const expectedPolicies = [[], policies('/usr/bin/other-helper', 'grant'),
                policies(accessPath, 'revoke'), policies(accessPath, 'grant')];
            describe = () => {
                assert(commands.length === 1, 'Wait for the dedicated policy after installation and before pkexec');
                const attempt = checks.length;
                checks.push(GLib.get_monotonic_time());
                if (mode === 'cancel-policy')
                    GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
                        cancellable.cancel();
                        return GLib.SOURCE_REMOVE;
                    });
                return mode === 'ready' ? expectedPolicies[attempt] : [];
            };
            const run = async argv => {
                commands.push(argv.join('|'));
                if (mode === 'cancel-install')
                    cancellable.cancel();
            };
            const start = GLib.get_monotonic_time();
            const error = await changeWifiDirectAccess(true, cancellable, checkout, fresh,
                {...accessOptions, available: () => commands.length > 0, run}).catch(failure => failure);
            assert(commands[0] === `pkexec|${checkout}/gdm-install.sh|wifi-direct-install`, 'Install carries no grant');
            if (mode === 'ready') {
                assert(!error && checks.length === 4 && commands.length === 2 &&
                    commands[1] === `/usr/bin/pkexec|${accessPath}|grant`,
                'A fresh install requests the dedicated grant only after both annotations match');
            } else if (mode === 'timeout') {
                const elapsed = GLib.get_monotonic_time() - start;
                assert(commands.length === 1 && error?.message.includes('Polkit could not confirm') &&
                    elapsed >= 4900000 && elapsed < 6000000, 'An unregistered policy times out without requesting a grant');
            } else {
                assert(commands.length === 1 && checks.length === (mode === 'cancel-install' ? 0 : 1) &&
                    error?.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED),
                'Cancellation stops the operation before the grant prompt');
            }
            assert(checks.every((time, i) => i === 0 || time - checks[i - 1] >= 249000),
                'Polkit policy checks are at least 250 ms apart');
        }
    } finally {
        Gio.bus_get = busGet;
        Gio.bus_get_finish = busGetFinish;
    }
}
const noNetworkManager = 'Wi-Fi Direct needs NetworkManager, iw, ip and nftables';
for (const reason of [noNetworkManager, 'No Wi-Fi device supports AP or Wi-Fi Direct mode'])
    assert((await firstInstall(true, reason)).reason === reason, 'Fresh setup keeps the hardware or backend reason');
const freshReadOnly = await firstInstall(false, noNetworkManager);
assert(!freshReadOnly.manualInstall && freshReadOnly.reason === WIFI_DIRECT_PACKAGE_REQUIRED &&
    freshReadOnly.packageReason === WIFI_DIRECT_PACKAGE_REQUIRED, 'Without a bundle, read-only /usr needs the package');
refusedGrant(freshReadOnly, false, WIFI_DIRECT_PACKAGE_REQUIRED);
entries.set('/usr/libexec', {...symlink, target: '/elsewhere'});
rejected('Refuse a linked libexec directory');
entries.delete('/usr/libexec');
check(['pkexec', `${checkout}/gdm-install.sh`, ...action], 'A missing libexec directory permits a first install');
entries.set('/usr/libexec', directory);
for (const path of [bundle, entrypoint, `${bundle}/${marker}`]) {
    entries.set(path, {...symlink, target: 'missing'});
    rejected(`Refuse an existing dangling ${path}`);
    entries.delete(path);
}
const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const temporary = GLib.dir_make_tmp('andromeda-admin-helper-XXXXXX');
const fixture = Gio.File.new_for_path(temporary);
const status = Gio.Subprocess.new([root.get_child('helper/andromeda-admin').get_path(), 'status', '--json',
    '--dest', fixture.get_child('absent').get_path(), '--no-dconf', '--no-greeter'], Gio.SubprocessFlags.STDOUT_PIPE);
const [, statusText] = status.communicate_utf8(null, null);
const {wifiDirect} = JSON.parse(statusText);
assert(status.get_successful() && wifiDirect.helperVersion === null && !wifiDirect.dropIn && !wifiDirect.granted,
    'JSON status reports the version, drop-in and grant for a fresh installation');
const customLibexec = fixture.get_child('custom libexec & helpers');
const customEntrypoint = customLibexec.get_child('andromeda-admin').get_path();
const installedDir = customLibexec.get_child('andromeda');
const localExtension = fixture.get_child('local extension');
const packagedExtension = '/opt/Andromeda/share/gnome-shell/extensions/andromeda@kent';
const policyName = 'io.github.kentallenduke.Andromeda.policy';
const policy = fixture.get_child(policyName).get_path();
const installedPaths = installedDir.get_child('paths.json').get_path();
const extensionPaths = localExtension.get_child('paths.json').get_path();
const extensionHint = localExtension.get_child('gdm-helper-path').get_path();

for (let parent = fixture; parent; parent = parent.get_parent())
    entries.set(parent.get_path(), directory);
for (const path of [customLibexec.get_path(), installedDir.get_path()])
    entries.set(path, directory);
entries.set(customEntrypoint, symlink);
entries.set(installedDir.get_child(marker).get_path(), regular);
for (const path of files)
    entries.set(installedDir.get_child(GLib.path_get_basename(path)).get_path(),
        path === files[0] ? program : regular);
for (const dir of [installedDir, localExtension])
    GLib.mkdir_with_parents(dir.get_path(), 0o700);

function remove(dir) {
    const children = dir.enumerate_children('standard::name,standard::type', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
    for (const child of children) {
        const file = dir.get_child(child.get_name());
        if (child.get_file_type() === DIRECTORY)
            remove(file);
        else
            file.delete(null);
    }
    children.close(null);
    dir.delete(null);
}

try {
    const refreshFixture = fixture.get_child('refresh');
    refreshFixture.make_directory(null);
    const refreshTest = Gio.Subprocess.new(['python3', '-I', '-c', String.raw`
from contextlib import redirect_stderr
import io
import json
import os
from pathlib import Path
import runpy
import subprocess
import sys
from unittest.mock import patch

helper, temporary = map(Path, sys.argv[1:])
destination = temporary / 'extension'
flags = ['--dest', str(destination), '--no-dconf', '--no-greeter']
admin = runpy.run_path(str(helper))['main']
paths = admin.__globals__['greeter_paths'](destination, True)
env = {key: value for key, value in os.environ.items() if key not in ('PKEXEC_UID', 'SUDO_UID')}

def run(*args):
    return subprocess.run([sys.executable, '-I', helper, *args], env=env, text=True, capture_output=True)

def write(path, text):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)

def snapshot(directory):
    return directory.stat().st_ino, {path.name: path.read_bytes() for path in directory.iterdir()}

result = run('refresh-login', *flags)
assert result.returncode == 0 and not result.stderr and not list(temporary.iterdir()), result
for action in ('refresh-login', 'refresh-boot-animation'):
    assert run(action).returncode == 1
    assert run(action, 'hide-volume=false').returncode == 2

write(paths.dconf, 'old dconf')
write(paths.locks, 'old locks')
write(paths.assets / 'palette.json', 'installed palette')
assert json.loads(run('status', '--json', *flags).stdout)['gdmConfigured']
result = run('refresh-login', *flags)
assert result.returncode == 0 and not result.stderr, result
assert paths.dconf.read_text() == 'old dconf' and paths.operation_lock.is_file() and paths.users.is_dir()
paths.live.symlink_to(paths.assets)
result = run('refresh-login', *flags)
assert result.returncode == 0 and not result.stderr and paths.dconf.read_text() == 'old dconf', result
paths.live.unlink()

home = temporary / 'extension-greeter-home'
settings = home / '.config/cursor-settings'
write(settings, "'Session Cursor'\n36\n")
write(home / '.local/share/icons/Session Cursor/cursors/left_ptr', 'Xcur session cursor')
write(home / '.config/monitors.xml', '<monitors version="2"></monitors>')
(paths.state / '.config').mkdir(parents=True)
write(paths.live / 'palette.json', 'live palette')
write(paths.live / 'cover.jpg', 'live cover')
assets_before, live_before = snapshot(paths.assets), snapshot(paths.live)
for name in ('extension.js', 'prefs.js', 'stylesheet.css', 'schemas/gschemas.compiled',
             'andromeda_pip.py', 'andromeda-model-server.py', 'data/model-server.json', 'lib/modelServer.js'):
    write(destination / name, '')
write(destination / 'metadata.json', json.dumps({'uuid': 'andromeda@kent', 'shell-version': ['51'],
                                                  'settings-schema': 'org.gnome.shell.extensions.andromeda'}))
sound = Path('sounds/andromeda-os')
for name in ('index.theme', 'index.theme.license', 'stereo/test.oga'):
    write(destination / sound / name, name)
installed_inode = destination.stat().st_ino

def cursor_settings(user, test_mode):
    assert test_mode and user.pw_uid == paths.live.stat().st_uid and Path(user.pw_dir) == home
    return settings.read_text().splitlines()

with patch.dict(os.environ, env, clear=True), redirect_stderr(io.StringIO()) as stderr, \
        patch.dict(admin.__globals__, {'read_cursor_settings': cursor_settings}):
    assert admin(['refresh-login', *flags]) == 0
assert not stderr.getvalue(), stderr.getvalue()
assert "cursor-theme='Session Cursor'" in paths.dconf.read_text() and 'cursor-size=36' in paths.dconf.read_text()
assert paths.locks.read_text().startswith('/org/gnome/shell/enabled-extensions\n')
assert (paths.icons / 'Session Cursor/cursors/left_ptr').read_text() == 'Xcur session cursor'
assert 'Copied by Andromeda' in (paths.state / '.config/monitors.xml').read_text()
assert (temporary / 'extension-sound-data/usr/share' / sound / 'stereo/test.oga').is_file()
assert snapshot(paths.assets) == assets_before and snapshot(paths.live) == live_before
assert destination.stat().st_ino == installed_inode and not (destination / '.andromeda-admin-copy').exists()

dconf_before = paths.dconf.read_bytes()
(destination / 'metadata.json').unlink()
(destination / 'extension.js').unlink()
result = run('refresh-login', *flags)
assert result.returncode == 0 and result.stderr.startswith('Warning: login screen refresh: '), result
assert len(result.stderr.splitlines()) == 1 and 'Verification failed' in result.stderr, result.stderr
assert paths.dconf.read_bytes() == dconf_before
assert snapshot(paths.assets) == assets_before and snapshot(paths.live) == live_before
`, root.get_child('helper/andromeda-admin').get_path(), refreshFixture.get_path()],
    Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE);
    const [, refreshOutput, refreshError] = refreshTest.communicate_utf8(null, null);
    assert(refreshTest.get_successful(), `Login screen refresh: ${refreshOutput}${refreshError}`);
    print('Login screen refresh: configuration gate, owner fallback, cursor and display settings, preserved assets and warning PASS');

    const probeExtension = fixture.get_child('probe');
    const probeHelpers = probeExtension.get_child('helper');
    GLib.mkdir_with_parents(probeHelpers.get_path(), 0o700);
    for (const name of ['andromeda-admin', 'andromeda-wifi-direct']) {
        const sleeper = probeHelpers.get_child(name);
        GLib.file_set_contents(sleeper.get_path(), '#!/bin/sh\nexec sleep 8\n');
        sleeper.set_attribute_uint32('unix::mode', 0o700, Gio.FileQueryInfoFlags.NONE, null);
    }
    const spawn = Gio.Subprocess.new;
    let child;
    Gio.Subprocess.new = (...args) => {
        child = spawn(...args);
        return child;
    };
    try {
        const probePath = probeExtension.get_path();
        const expired = await wifiDirectStatus(probePath, null, {query}).catch(error => error);
        child.wait(null);
        assert(expired.message.endsWith('timed out') && child.get_if_signaled(), 'The status deadline terminates its subprocess');
        const versionHelper = probeHelpers.get_child('andromeda-wifi-direct');
        const installedEntries = new Map([...defaults, [versionHelper.get_path(), program]]);
        const compareVersion = cancellable => wifiDirectStatus(probePath, cancellable,
            {query: file => query(file, installedEntries), readStatus: async () => ready});
        const cancellable = new Gio.Cancellable();
        child = null;
        const pending = compareVersion(cancellable);
        await Promise.resolve();
        assert(child, 'Start the checkout version probe before canceling');
        cancellable.cancel();
        const cancelled = await pending.catch(error => error);
        child.wait(null);
        assert(cancelled.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED) && child.get_if_signaled(),
            'Canceling the version probe terminates its subprocess');
        const versionExpired = await compareVersion(null).catch(error => error);
        child.wait(null);
        assert(versionExpired.message?.endsWith('timed out') && child.get_if_signaled(),
            'A checkout version timeout rejects otherwise ready status and terminates the subprocess');
        GLib.file_set_contents(versionHelper.get_path(), '#!/bin/sh\nprintf "unknown\\n"\n');
        versionHelper.set_attribute_uint32('unix::mode', 0o700, Gio.FileQueryInfoFlags.NONE, null);
        const invalid = await compareVersion(null).catch(error => error);
        assert(invalid.message?.includes('invalid version'), 'Invalid checkout version output rejects otherwise ready status');
    } finally {
        Gio.Subprocess.new = spawn;
    }

    for (const relative of [...files, ...wifiFiles]) {
        const file = root.get_child(relative);
        file.copy(installedDir.get_child(file.get_basename()), Gio.FileCopyFlags.NONE, null, null);
    }
    const skew = cancellable => adminHelperUpdateNotice(root.get_path(), cancellable,
        {query, entrypoint: customEntrypoint, policy});
    const originalPolicy = root.get_child(`helper/${policyName}`).get_path();
    const wifiRule = new TextDecoder().decode(root.get_child(wifiFiles[1]).load_contents(null)[1])
        .replace('@INSTALL_UID@', '1000');
    let uidChecks = 0;
    const polkit = {
        addRule(rule) { this.rule = rule; },
        Result: {YES: 'yes', NO: 'no'},
        spawn(args) {
            uidChecks++;
            assert(JSON.stringify(args.slice(0, 3)) === '["/usr/bin/id","-u","--"]', 'Resolve the subject UID directly');
            if (args[3] === 'installer')
                return '1000\n';
            if (args[3] === 'another-user')
                return '1001\n';
            throw new Error('Unknown account');
        },
    };
    new Function('polkit', wifiRule)(polkit);
    const wifiAction = {id: 'io.github.kentallenduke.Andromeda.wifi-direct'};
    const subject = {user: 'installer', local: false, active: false};
    assert(polkit.rule(wifiAction, subject) === 'yes', 'Authorize the installer outside the login session');
    assert(polkit.rule(wifiAction, {...subject, user: 'another-user', local: true, active: true}) === 'no',
        'Deny a different active user');
    assert(polkit.rule(wifiAction, {...subject, user: 'unknown'}) === 'no', 'Deny a failed identity lookup');
    const grantStatus = {id: 'io.github.kentallenduke.Andromeda.wifi-direct-grant-present'};
    assert(polkit.rule(grantStatus, {...subject, user: 'another-user'}) === 'yes',
        'A different account can discover that a grant exists');
    for (const action of ['admin', 'setup', 'install-update', 'wifi-direct-grant', 'wifi-direct-revoke'])
        assert(polkit.rule({id: `io.github.kentallenduke.Andromeda.${action}`}, subject) === undefined,
            'Leave administrator actions to their own policies');
    assert(uidChecks === 3, 'Resolve the UID only for the promptless helper action');
    Gio.Subprocess.new(['python3', '-I', root.get_child('packaging/policy.py').get_path(),
        originalPolicy, policy, customEntrypoint], Gio.SubprocessFlags.NONE).wait_check(null);
    const generated = new TextDecoder().decode(GLib.file_get_contents(policy)[1]);
    assert(!await skew(null), 'A matching bundle uses the same policy transform as packaging');
    for (const relative of [...files, ...wifiFiles]) {
        const source = root.get_child(relative);
        const file = installedDir.get_child(source.get_basename());
        GLib.file_set_contents(file.get_path(), 'different contents');
        assert(await skew(null) === checkoutUpdate, `Detect changed ${relative} and give the checkout update command`);
        source.copy(file, Gio.FileCopyFlags.OVERWRITE, null, null);
    }
    for (const [original, replacement] of [['auth_admin', 'auth_admin_keep'],
        ['Authentication is required', 'Please authenticate'], ['andromeda-admin</annotate>', 'other</annotate>']]) {
        GLib.file_set_contents(policy, generated.replace(original, replacement));
        assert(await skew(null), `Detect changed policy text: ${original}`);
    }
    Gio.File.new_for_path(policy).delete(null);
    assert(await skew(null), 'Detect a missing installed policy');
    const cancellable = new Gio.Cancellable();
    const pending = skew(cancellable);
    cancellable.cancel();
    assert(!await pending, 'Cancel a pending comparison without reporting skew');

    const installedMarker = installedDir.get_child(marker).get_path();
    entries.delete(installedMarker);
    assert(await skew(null) === packageUpdate, 'An unmarked trusted helper gives package update instructions');
    entries.set(installedMarker, regular);
    GLib.file_set_contents(installedPaths, JSON.stringify({helper: customEntrypoint, extension: packagedExtension}));
    entries.set(installedPaths, regular);
    GLib.file_set_contents(extensionHint, `${customEntrypoint}\n`);
    GLib.file_set_contents(extensionPaths, JSON.stringify({helper: customEntrypoint, extension: packagedExtension}));
    const deniedArgv = makeAdminArgv(() => { throw new Error('Permission denied'); });
    rejected('A failed query for missing paths.json keeps the checkout repair message',
        probeExtension.get_path(), action, repair, deniedArgv);
    rejected('A failed query for existing paths.json gives the package repair message',
        localExtension.get_path(), action, packageRepair, deniedArgv);
    const argv = ['pkexec', installedDir.get_child('andromeda-admin').get_path(), ...action, '--source', packagedExtension];
    for (const config of [extensionHint, extensionPaths]) {
        entries.set(config, regular);
        check(argv, `Use the package's helper and --source via ${GLib.path_get_basename(config)}`, localExtension.get_path());
        entries.delete(config);
    }

    entries.set(entrypoint, {...symlink, target: installedDir.get_child('andromeda-admin').get_path()});
    check(argv, 'Use the installed package metadata when called from a checkout');
    const oldPackage = await probe(7, undefined, customEntrypoint);
    const updatePackage = 'Update the Andromeda system package';
    assert(oldPackage.packageReason === updatePackage && oldPackage.reason === updatePackage,
        'A checkout probe cannot advertise commands missing from the installed package');
    const customPackage = await probe(7, ready, customEntrypoint);
    assert(customPackage.installed && !customPackage.reason,
        'Use the installed package status for its own configured paths');
    const packagedProbe = await wifiDirectStatus(localExtension.get_path(), null, {query, readStatus: async () => ({...ready})});
    assert(!packagedProbe.manualInstall && !packagedProbe.reason,
        'A package that supports Wi-Fi Direct setup uses its own helper');
    const oldPackagedProbe = await wifiDirectStatus(localExtension.get_path(), null, {query, readStatus: async () => undefined});
    assert(oldPackagedProbe.reason === updatePackage, 'An older package also reports the update from its own extension');
    const strictPackage = await probe(7, {...ready, optionalSetupGrant: undefined}, customEntrypoint);
    assert(strictPackage.reason === updatePackage && !strictPackage.packageReason,
        'Setup requires the package update if a grant conflict would still fail setup');
    const incompletePackage = await probe(7, missing, customEntrypoint);
    assert(incompletePackage.reason === WIFI_DIRECT_PACKAGE_REQUIRED && !incompletePackage.manualInstall,
        'A missing system package helper keeps the package instructions');
    refusedGrant(incompletePackage, true, WIFI_DIRECT_PACKAGE_REQUIRED);
    assert(await adminHelperUpdateNotice(root.get_path(), null, {query, policy}) === packageUpdate,
        'Package metadata takes precedence over a helper marker when reporting skew to a checkout');
    GLib.file_set_contents(policy, generated);
    assert(!await adminHelperUpdateNotice(root.get_path(), null, {query, policy}),
        'The packaged entry point is used in the checkout policy comparison');
    entries.set(extensionHint, regular);
    assert(!await adminHelperUpdateNotice(localExtension.get_path(), null, {query, policy}),
        'A packaged extension skips the checkout comparison');
    entries.set(extensionPaths, regular);
    const packagePath = localExtension.get_path();
    const dropInPath = '/etc/NetworkManager/conf.d/50-andromeda-quickshare.conf';
    const queryDropIn = file => {
        assert(file.get_path() === dropInPath, 'Query the NetworkManager drop-in');
        return query(file);
    };
    const packagedWifiStatus = (status, dropInQuery = queryDropIn) => wifiDirectStatus(packagePath, null, {
        query, queryDropIn: dropInQuery, readStatus: async () => status,
    });
    const missingPackage = await packagedWifiStatus(missing);
    assert(missingPackage.reason === fastTransfersRepair && missingPackage.packageReason === WIFI_DIRECT_PACKAGE_REQUIRED &&
        !missingPackage.manualInstall && !missingPackage.dropInRestore, 'A missing packaged helper tells its users to reinstall');
    refusedGrant(missingPackage, true, fastTransfersRepair, packagePath);
    const restorablePackage = await packagedWifiStatus(missingDropIn);
    assert(restorablePackage.packageReason === null && !restorablePackage.manualInstall &&
        restorablePackage.dropInRestore && restorablePackage.reason === missingDropIn.reason,
        'A current packaged helper can restore its missing drop-in');
    assert(wifiDirectAccessArgv(packagePath, true, restorablePackage, accessOptions).join('|') ===
        ['pkexec', installedDir.get_child('andromeda-admin').get_path(), 'wifi-direct-install', '--source', packagedExtension].join('|'),
    'Allow restores the drop-in through the packaged helper');
    for (const [label, info] of [['An edited drop-in', regular],
        ['A dangling drop-in symlink', {...symlink, target: 'missing.conf'}]]) {
        entries.set(dropInPath, info);
        const blocked = await packagedWifiStatus(missingDropIn);
        assert(blocked.reason === fastTransfersRepair && blocked.packageReason === WIFI_DIRECT_PACKAGE_REQUIRED &&
            !blocked.manualInstall && !blocked.dropInRestore, `${label} keeps the reinstall result`);
        refusedGrant(blocked, true, fastTransfersRepair, packagePath);
    }
    entries.delete(dropInPath);
    const unreadableDropIn = await packagedWifiStatus(missingDropIn, () => {
        throw new GLib.Error(Gio.IOErrorEnum, Gio.IOErrorEnum.PERMISSION_DENIED, 'Access denied');
    });
    assert(unreadableDropIn.reason === fastTransfersRepair &&
        unreadableDropIn.packageReason === WIFI_DIRECT_PACKAGE_REQUIRED &&
        !unreadableDropIn.manualInstall && !unreadableDropIn.dropInRestore,
    'A failed drop-in query keeps the reinstall result');
    const incompleteCheckout = await wifiDirectStatus(checkout, null, {
        query, queryDropIn, readStatus: async () => missingDropIn,
    });
    assert(incompleteCheckout.reason === WIFI_DIRECT_PACKAGE_REQUIRED &&
        incompleteCheckout.packageReason === WIFI_DIRECT_PACKAGE_REQUIRED &&
        !incompleteCheckout.manualInstall && !incompleteCheckout.dropInRestore,
    'A checkout using the packaged helper still needs the system package to repair an absent drop-in');
    refusedGrant(incompleteCheckout, true, WIFI_DIRECT_PACKAGE_REQUIRED);
    const oldIncompleteStatus = {...missingDropIn};
    delete oldIncompleteStatus.optionalSetupGrant;
    const oldIncompletePackage = await packagedWifiStatus(oldIncompleteStatus);
    const busGet = Gio.bus_get;
    Gio.bus_get = () => { throw new Error('An incomplete older helper must not poll Polkit'); };
    try {
        const failure = await changeWifiDirectAccess(true, null, localExtension.get_path(), oldIncompletePackage, {
            ...accessOptions, available: () => true,
            run: () => { throw new Error('An incomplete older helper must not request a grant'); },
        }).catch(error => error);
        assert(failure?.message === fastTransfersRepair, 'An incomplete older helper asks for a reinstall before waiting');
    } finally {
        Gio.bus_get = busGet;
    }
    entries.set(customLibexec.get_path(), {...directory, mode: 0o775});
    rejected('The same trust checks apply to a custom libexecdir', localExtension.get_path(), action, packageRepair);
    entries.set(customLibexec.get_path(), directory);
    entries.set(installedPaths, {...regular, mode: 0o664});
    rejected('Refuse untrusted packaged paths metadata', localExtension.get_path(), action, packageRepair);
    entries.delete(customEntrypoint);
    rejected('A missing packaged helper does not fall back to checkout code', localExtension.get_path(), action, packageRepair);
} finally {
    remove(fixture);
}
print('Administrator helper selection, packaged paths, policy skew and cancellation PASS');
