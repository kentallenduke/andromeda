// Spawned by browser-downloads-test.js with a private HOME and XDG tree.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {browserHostStatus, syncBrowserHosts, uninstallBrowserHosts} from '../lib/browserHost.js';
import {STASH_BUS_NAME} from '../lib/toteDownloads.js';

const [root, source] = ARGV;
const home = GLib.get_home_dir();
const data = GLib.get_user_data_dir();
const config = GLib.get_user_config_dir();
const id = 'andromeda-stash@kentallenduke.github.io';
const chromiumId = 'capgaddkbamplhgooopknikmbilgjdgd';
const hostName = 'io.github.kentallenduke.andromeda_stash';
const firefox = 'org.mozilla.firefox';
const app = `${home}/.var/app/${firefox}`;
const sandbox = `${app}/config/mozilla/native-messaging-hosts`;
const legacy = `${app}/.mozilla/native-messaging-hosts/${hostName}.json`;
const systemRoot = `${root}/system`;
const systemPolicy = `${systemRoot}/var/lib/flatpak/extension/${firefox}.systemconfig`;
const base = `${data}/flatpak/extension/${firefox}.systemconfig`;
const branch = `${base}/x86_64/test-branch`;
const policy = `${branch}/policies/policies.json`;
const marker = `${branch}/.andromeda-stash`;
const override = `${data}/flatpak/overrides/${firefox}`;
const journal = `${data}/andromeda/browser/flatpak-firefox.json`;
const brave = `${config}/BraveSoftware/Brave-Origin`;
const braveManifest = `${brave}/NativeMessagingHosts/${hostName}.json`;
const chromeManifest = `${config}/google-chrome/NativeMessagingHosts/${hostName}.json`;
const firefoxManifest = `${home}/.mozilla/native-messaging-hosts/${hostName}.json`;
const wrapper = `${data}/andromeda/browser/andromeda-stash-host`;
const fixtureSource = `${root}/source with 'quote'`;
let now = 1_000_000;
let detected = null;
let detectionCalls = 0;
const options = {systemRoot, now: () => now, flatpakInfo: async () => {
    detectionCalls++;
    return detected;
}};
const sync = (path = source) => syncBrowserHosts(path, new Gio.Cancellable(), options);
const status = (path = source) => browserHostStatus(path, new Gio.Cancellable(), options);

async function withFileMethod(method, intercept, action) {
    const original = Object.getOwnPropertyDescriptor(Gio.File.prototype, method);
    Gio.File.prototype[method] = function (...args) {
        return intercept(this, args, () => original.value.apply(this, args));
    };
    try {
        await action();
    } finally {
        Object.defineProperty(Gio.File.prototype, method, original);
    }
}

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

const file = path => Gio.File.new_for_path(path);
const mkdir = path => GLib.mkdir_with_parents(path, 0o700);
const exists = path => GLib.file_test(path, GLib.FileTest.EXISTS);
const remove = path => file(path).delete(null);
const stat = path => file(path).query_info('unix::mode,unix::inode,etag::value', Gio.FileQueryInfoFlags.NONE, null);
const mode = path => stat(path).get_attribute_uint32('unix::mode') & 0o777;
const stamp = path => [stat(path).get_attribute_uint64('unix::inode'), stat(path).get_etag()].join('/');
const read = path => new TextDecoder().decode(GLib.file_get_contents(path)[1]);
const json = path => JSON.parse(read(path));
function write(path, contents) {
    mkdir(GLib.path_get_dirname(path));
    GLib.file_set_contents(path, contents);
}
function copy(name) {
    const target = `${fixtureSource}/browser/${name}`;
    mkdir(GLib.path_get_dirname(target));
    file(`${source}/browser/${name}`).copy(file(target), Gio.FileCopyFlags.OVERWRITE, null, null);
}
assert(home === `${root}/system-home/user` && data === `${home}/.local/share` &&
    config === `${root}/real-home/user/.config` &&
    root.startsWith(`${GLib.get_tmp_dir()}/andromeda-browser-test-`), 'A private HOME and XDG tree are required');

mkdir(brave);
mkdir(`${home}/.mozilla`);
write(chromeManifest, '{"description":"foreign"}\n');
const linked = `${root}/linked`;
mkdir(linked);
file(`${config}/chromium`).make_symbolic_link(linked, null);
mkdir(`${config}/vivaldi`);
file(`${config}/vivaldi/NativeMessagingHosts`).make_symbolic_link(linked, null);
file(`${home}/.var`).make_symbolic_link(linked, null);
mkdir(`${linked}/app/${firefox}`);
const homeResolution = new Gio.Cancellable();
let homeLinkQueries = 0;
await withFileMethod('query_info', () => {
    throw new Error('Browser host sync queried file info synchronously');
}, () => withFileMethod('query_info_async', (target, args, proceed) => {
    if (target.get_path() !== `${root}/system-home` || !args[0].includes('standard::symlink-target'))
        return proceed();
    homeLinkQueries++;
    if (args[3] !== homeResolution)
        return proceed();
    GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
        homeResolution.cancel();
        proceed();
        return GLib.SOURCE_REMOVE;
    });
}, async () => {
    await syncBrowserHosts(source, homeResolution, options);
    assert(homeResolution.is_cancelled() && homeLinkQueries === 1 && detectionCalls === 0,
        'The home query yields to the main loop and uses the setup cancellable before detection starts');
    await sync();
    assert(homeLinkQueries === 2, 'The next sync resolves the home symlink once and reuses it for all managed paths');
}));
await status();
await sync();
assert(detectionCalls === 3, 'Flatpak detection runs once per sync or status check');
assert(!exists(`${config}/google-chrome-beta`) && !exists(`${linked}/NativeMessagingHosts`) &&
    !exists(`${linked}/${hostName}.json`) && !exists(`${linked}/app/${firefox}/config`),
'Missing profiles and symlinked directories inside HOME are skipped');
assert(read(chromeManifest) === '{"description":"foreign"}\n', 'A foreign manifest stays byte for byte');
assert(json(braveManifest).name === hostName && json(braveManifest).path === wrapper &&
    json(braveManifest).type === 'stdio' &&
    json(braveManifest).allowed_origins[0] === `chrome-extension://${chromiumId}/` &&
    json(firefoxManifest).allowed_extensions[0] === id, 'Chrome and Firefox manifests use the right allowlists');
assert(mode(wrapper) === 0o755 && mode(braveManifest) === 0o644 &&
    exists(`${root}/real-home/user/.local/share/andromeda/browser/andromeda-stash-host`),
'Folder installs work through a symlink above HOME and use the expected file modes');
remove(`${config}/chromium`);
remove(`${config}/vivaldi/NativeMessagingHosts`);
remove(`${home}/.var`);
const before = stamp(braveManifest);
await sync();
assert(stamp(braveManifest) === before, 'An unchanged manifest is not rewritten');
assert((await status()).includes("Brave, Vivaldi: install Andromeda's package or run the login screen setup"),
    'The status lists found Chromium browsers without the external CRX');
const localCrx = 'var/lib/andromeda/browser/andromeda-stash.crx';
if (exists(`${source}/browser/andromeda-stash.crx`)) {
    mkdir(`${systemRoot}/var/lib/andromeda/browser`);
    file(`${source}/browser/andromeda-stash.crx`).copy(file(`${systemRoot}/${localCrx}`),
        Gio.FileCopyFlags.NONE, null, null);
    write(`${systemRoot}/usr/share/chromium/extensions/${chromiumId}.json`,
        JSON.stringify({external_crx: `/${localCrx}`,
            external_version: json(`${source}/browser/manifest.chromium.json`).version}));
    assert((await status()).startsWith('Installed in Brave'), 'The helper CRX and a user host are reported together');
}
const packageHost = `${systemRoot}/usr/libexec/andromeda/andromeda-stash-host`;
write(packageHost, '#!/bin/sh\n# Andromeda Stash native messaging host\n');
const chromeCrx = 'usr/share/andromeda/browser/andromeda-stash.crx';
write(`${systemRoot}/${chromeCrx}`, 'fixture CRX');
write(`${systemRoot}/usr/share/google-chrome/extensions/${chromiumId}.json`,
    JSON.stringify({external_crx: `/${chromeCrx}`}));
const blockedChrome = 'Chrome: an old helper file is in the way';
const shadowed = (await status()).split('\n');
assert(shadowed.includes(blockedChrome) && !shadowed.some(line => line.startsWith('Installed in ') && line.includes('Chrome')),
    'A foreign per-user Chrome host shadows the packaged host');
const foreignChrome = read(chromeManifest);
remove(chromeManifest);
assert((await status()).split('\n')[0].includes('Chrome'), 'Chrome reports the packaged host without a user manifest');
const chromeHosts = GLib.path_get_dirname(chromeManifest);
remove(chromeHosts);
file(chromeHosts).make_symbolic_link(linked, null);
mkdir(`${config}/google-chrome-beta`);
const uncheckedChrome = (await status()).split('\n');
assert(uncheckedChrome.includes("Chrome: the helper file couldn't be checked") &&
    !uncheckedChrome.some(line => line.startsWith('Installed in ') && line.includes('Chrome')),
'A symlinked user host directory prevents Chrome from reporting the packaged host, even with another profile');
remove(`${config}/google-chrome-beta`);
remove(chromeHosts);
write(chromeManifest, read(braveManifest));
const wrapperFile = file(wrapper);
wrapperFile.set_attribute_uint32('unix::mode', 0o644, Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
assert((await status()).includes(blockedChrome), 'A non-executable user helper shadows the packaged host');
remove(wrapper);
assert((await status()).includes(blockedChrome), 'An owned manifest with a missing helper shadows the packaged host');
write(chromeManifest, foreignChrome);
await sync();
assert(!exists(wrapper) && !exists(braveManifest) && !exists(firefoxManifest) && exists(chromeManifest),
    'A packaged install removes only the managed folder-install files');
remove(packageHost);

for (const name of ['stash-sandbox-host.py', 'stashbus.py', 'manifest.firefox.json'])
    copy(name);
detected = {arch: 'x86_64', branch: 'test-branch'};
await sync(fixtureSource);
assert(read(wrapper).includes(GLib.shell_quote(`${fixtureSource}/stash-browser-host.js`)),
    'The per-user wrapper shell-quotes the extension path');
assert(exists(app) && json(legacy).path === `${sandbox}/andromeda-stash-host` &&
    json(`${sandbox}/${hostName}.json`).path === json(legacy).path, 'Both manifests use the in-sandbox path');
assert(read(`${sandbox}/andromeda-stash-host`).startsWith('#!/usr/bin/python3 -I\n# Andromeda Stash sandbox host\n') &&
    read(`${sandbox}/stashbus.py`).startsWith('# Andromeda Stash sandbox host\n') &&
    mode(`${sandbox}/andromeda-stash-host`) === 0o755 && mode(`${sandbox}/stashbus.py`) === 0o644,
'Installed sandbox files have the ownership markers and modes');
const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE});
launcher.setenv('DBUS_SESSION_BUS_ADDRESS', `unix:path=${root}/no-bus`, true);
const host = launcher.spawnv([`${sandbox}/andromeda-stash-host`]);
const [, stdout, stderr] = host.communicate_utf8(null, null);
assert(host.get_successful() && !stdout && stderr.includes('running the native host') &&
    !stderr.includes('ModuleNotFoundError'), 'The installed isolated Python host imports its adjacent bus module');
assert(!exists(base) && (await status(fixtureSource)).includes('Firefox: waiting for the add-on to be signed'),
    'A missing signed XPI skips policy setup and shows the pending status');

const talk = `${STASH_BUS_NAME}=talk\n`;
assert(read(override) === `[Session Bus Policy]\n${talk}` && json(journal).createdFile &&
    json(journal).createdGroup && json(journal).status === 'applied', 'A new scoped override is journaled');
await uninstallBrowserHosts();
assert(!exists(override) && !exists(journal), 'Undo removes the override file it created');
const original = '# user comment\n[Session Bus Policy]\n  org.example.Session = talk\n\n[Environment]\nA=1';
write(override, original);
detected = null;
const beforeOverride = new Gio.Cancellable();
await withFileMethod('move_async', (target, args, proceed) => {
    if (args[0].get_path() === journal) {
        const finish = args.at(-1);
        args[args.length - 1] = (...result) => {
            beforeOverride.cancel();
            finish(...result);
        };
    }
    return proceed();
}, () => syncBrowserHosts(fixtureSource, beforeOverride, options));
assert(beforeOverride.is_cancelled() && read(override) === original && json(journal).status === 'pending',
    'Cancellation after the pending journal is saved leaves the override untouched');
const duringOverride = new Gio.Cancellable();
await withFileMethod('replace_contents_bytes_async', (target, args, proceed) => {
    if (target.get_path() === override) {
        assert(args[4] === duringOverride && json(journal).status === 'pending',
            'The override write uses the setup cancellable and starts with a pending journal');
        duringOverride.cancel();
    }
    return proceed();
}, () => syncBrowserHosts(fixtureSource, duringOverride, options));
assert(duringOverride.is_cancelled() && read(override) === original && json(journal).status === 'pending',
    'Cancellation at the override write leaves the journal pending for a retry');

const pendingEdit = '\n# edited while setup was pending\n';
write(override, original + pendingEdit);
await sync(fixtureSource);
assert(read(override) === original.replace('[Session Bus Policy]\n', `[Session Bus Policy]\n${talk}`) + pendingEdit &&
    json(journal).status === 'applied', 'A pending journal retries the missing key and keeps later edits');
write(journal, JSON.stringify({...json(journal), status: 'pending'}));
const appliedStamp = stamp(override);
await sync(fixtureSource);
assert(json(journal).status === 'applied' && stamp(override) === appliedStamp,
    'A pending journal with the key already present becomes applied without rewriting the override');
await uninstallBrowserHosts();
assert(read(override) === original + pendingEdit, 'Undo restores the retry baseline bytes');
write(override, original);

await sync(fixtureSource);
const later = '\n# added afterward\n[Context]\nfilesystems=home:ro;\n';
write(override, read(override) + later);
await uninstallBrowserHosts();
assert(read(override) === original + later, 'Undo keeps edits made after setup');
await sync(fixtureSource);
write(override, read(override).replace(talk, ''));
await sync(fixtureSource);
assert(read(override) === original + later && exists(journal), 'A removed bus key stays removed');
const {status: appliedStatus, ...legacyJournal} = json(journal);
assert(appliedStatus === 'applied', 'The absent key kept the applied journal');
write(journal, JSON.stringify(legacyJournal));
await sync(fixtureSource);
assert(read(override) === original + later, 'An older journal still respects an intentionally removed key');
await uninstallBrowserHosts();

detected = {arch: 'x86_64', branch: 'test-branch'};
if (exists(`${source}/browser/andromeda-stash.xpi`))
    copy('andromeda-stash.xpi');
else
    write(`${fixtureSource}/browser/andromeda-stash.xpi`, 'fixture XPI');
{
    const signedVersion = json(`${fixtureSource}/browser/manifest.firefox.json`).version;
    const archive = `${branch}/andromeda-stash-${signedVersion}.xpi`;
    for (const failurePath of [marker, policy]) {
        const failure = new Error('Injected Firefox policy write failure');
        let caught;
        try {
            await withFileMethod('move_async', (target, args, proceed) => {
                const destination = args[0].get_path();
                if (destination === archive)
                    assert(exists(marker) && !exists(`${branch}/policies`), 'The marker precedes the XPI and policies directory');
                if (destination === failurePath)
                    throw failure;
                return proceed();
            }, () => sync(fixtureSource));
        } catch (error) {
            caught = error;
        }
        assert(caught === failure && !exists(base) && !exists(`${data}/flatpak/extension`) && exists(override),
            'A failed policy setup removes its files and directories and leaves the override intact');
    }
    write(policy, '{"policies":{"DisableTelemetry":true}}\n');
    await sync(fixtureSource);
    assert(!exists(marker) && json(policy).policies.DisableTelemetry, 'A foreign per-user policy is preserved');
    remove(policy);
    remove(`${branch}/policies`);
    remove(branch);
    remove(`${base}/x86_64`);
    remove(base);
    mkdir(systemPolicy);
    await sync(fixtureSource);
    assert(!exists(base) && exists(`${data}/flatpak/extension`),
        'A system policy blocks installation and leaves a pre-existing extension parent');
    remove(systemPolicy);
    remove(`${data}/flatpak/extension`);
    await sync(fixtureSource);
    assert(json(policy).policies.ExtensionSettings[id].install_url.endsWith(`andromeda-stash-${signedVersion}.xpi`) &&
        exists(archive) && exists(marker),
    'A fresh policy targets the correct branch and a versioned signed add-on');
    assert((await status(fixtureSource)).includes('Firefox: restart Firefox to finish'), 'Restart hint after first policy write');
    now += 600_000;
    assert((await status(fixtureSource)).includes('Firefox') &&
        !(await status(fixtureSource)).includes('restart Firefox'), 'Restart hint expires exactly after ten minutes');

    const foreignFile = `${branch}/user-policy.conf`;
    const ownedJson = read(policy);
    mkdir(systemPolicy);
    write(foreignFile, 'user policy\n');
    await sync(fixtureSource);
    assert(exists(marker) && exists(archive) && read(policy) === ownedJson && read(foreignFile) === 'user policy\n' &&
        (await status(fixtureSource)).includes('Firefox: another policy is in the way'),
    'A later administrator policy leaves a per-user tree containing another file intact and reports the conflict');
    remove(foreignFile);
    const mixedPolicy = JSON.stringify({policies: {...json(policy).policies, DisableTelemetry: true}});
    write(policy, mixedPolicy);
    await sync(fixtureSource);
    assert(exists(marker) && exists(archive) && read(policy) === mixedPolicy &&
        (await status(fixtureSource)).includes('Firefox: another policy is in the way'),
    'An additional policy in the owned JSON also prevents removal');
    write(policy, ownedJson);
    assert(json(marker).createdParents.includes('extension'), 'Policy marker records creation of the extension parent');
    remove(`${fixtureSource}/browser/andromeda-stash.xpi`);
    await sync(fixtureSource);
    assert(!exists(base), 'An exclusively owned policy tree yields to the administrator');
    assert(!exists(`${data}/flatpak/extension`), 'An empty extension parent we created is removed');
    assert(!(await status(fixtureSource)).includes('another policy'), 'Status no longer reports a policy conflict');
    remove(systemPolicy);
    if (exists(`${source}/browser/andromeda-stash.xpi`))
        copy('andromeda-stash.xpi');
    else
        write(`${fixtureSource}/browser/andromeda-stash.xpi`, 'fixture XPI');
    await sync(fixtureSource);

    write(policy, 'invalid json\n');
    await sync(fixtureSource);
    assert(read(policy) === 'invalid json\n', 'Malformed policy JSON is left alone');
    const userSettings = {installation_mode: 'blocked'};
    const oldEntry = {installation_mode: 'normal_installed',
        install_url: `file:///app/etc/firefox/andromeda-stash-${signedVersion}.xpi`};
    write(policy, JSON.stringify({extra: true, policies: {
        DisableTelemetry: true, ExtensionSettings: {[id]: oldEntry, 'user@example': userSettings},
    }}));
    const versionParts = signedVersion.split('.').map(Number);
    versionParts[versionParts.length - 1]++;
    const nextVersion = versionParts.join('.');
    const manifest = `${fixtureSource}/browser/manifest.firefox.json`;
    write(manifest, JSON.stringify({...json(manifest), version: nextVersion}));
    write(`${branch}/andromeda-stash-99.xpi`, 'user file');
    await sync(fixtureSource);
    const merged = json(policy);
    assert(merged.extra && merged.policies.DisableTelemetry &&
        merged.policies.ExtensionSettings['user@example'].installation_mode === 'blocked' &&
        merged.policies.ExtensionSettings[id].install_url.endsWith(`${nextVersion}.xpi`) &&
        !exists(`${branch}/andromeda-stash-${signedVersion}.xpi`) && exists(`${branch}/andromeda-stash-99.xpi`),
    'Updates merge policies and prune only owned archives');
    await uninstallBrowserHosts();
    const restored = json(policy);
    assert(restored.extra && restored.policies.DisableTelemetry &&
        restored.policies.ExtensionSettings['user@example'].installation_mode === 'blocked' &&
        !(id in restored.policies.ExtensionSettings) && exists(`${branch}/andromeda-stash-99.xpi`) &&
        !exists(`${branch}/andromeda-stash-${nextVersion}.xpi`) && !exists(marker),
    'Uninstall keeps merged policies and unrelated files');
}

assert(!exists(wrapper) && !exists(braveManifest) && !exists(firefoxManifest) && exists(chromeManifest) &&
    !exists(legacy) && !exists(`${sandbox}/andromeda-stash-host`) && !exists(`${sandbox}/stashbus.py`),
'Uninstall removes the owned wrapper, manifests and sandbox pair only');
const nothing = new Gio.Cancellable();
nothing.cancel();
const calls = detectionCalls;
await syncBrowserHosts(fixtureSource, nothing, options);
assert(detectionCalls === calls && !exists(wrapper), 'A canceled setup starts no browser detection or writes');
write(wrapper, '# foreign wrapper\n');
await sync(fixtureSource);
await uninstallBrowserHosts();
assert(read(wrapper) === '# foreign wrapper\n' && !exists(braveManifest), 'A foreign wrapper stays unused and untouched');
print('Browser host ownership, policy, override, import, and status checks passed.');
