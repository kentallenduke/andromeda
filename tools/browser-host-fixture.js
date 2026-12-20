// Spawned by browser-downloads-test.js with a private HOME and XDG tree.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {browserHostStatus, syncBrowserHosts, uninstallBrowserHosts, watchBrowserInstalls, xpiVersion} from '../lib/browserHost.js';
import {STASH_BUS_NAME} from '../lib/toteDownloads.js';

const [root, source] = ARGV;
const home = GLib.get_home_dir();
const data = GLib.get_user_data_dir();
const config = GLib.get_user_config_dir();
const id = 'andromeda-stash@kentallenduke.github.io';
const chromiumId = 'capgaddkbamplhgooopknikmbilgjdgd';
const hostName = 'io.github.kentallenduke.andromeda_stash';
const firefox = 'org.mozilla.firefox';
const chromium = 'org.chromium.Chromium';
const chromiumApps = [
    ['Brave', 'com.brave.Browser', 'BraveSoftware/Brave-Browser'],
    ['Edge', 'com.microsoft.Edge', 'microsoft-edge'],
    ['Vivaldi', 'com.vivaldi.Vivaldi', 'vivaldi'],
    ['Chrome', 'com.google.Chrome', 'google-chrome'],
];
const app = `${home}/.var/app/${firefox}`;
const sandbox = `${app}/config/mozilla/native-messaging-hosts`;
const sandboxConfigManifest = `${sandbox}/${hostName}.json`;
const legacy = `${app}/.mozilla/native-messaging-hosts/${hostName}.json`;
const systemRoot = `${root}/system`;
const chromePolicies = `${systemRoot}/etc/opt/chrome/policies/managed`;
const chromePolicy = `${chromePolicies}/00-andromeda-stash.json`;
const laterChromePolicy = `${chromePolicies}/90-site.json`;
const sitePolicy = '{\n// Site extensions\n"ExtensionSettings": {"*": {"installation_mode": "blocked"}},\n}';
const ownChromePolicy = JSON.stringify({ExtensionSettings: {[chromiumId]: {
    installation_mode: 'normal_installed',
    update_url: 'https://kentallenduke.github.io/andromeda/stash/updates.xml',
    override_update_url: true,
}}});
const chromeSetup = "Chrome: install Andromeda's package or run the login screen setup";
const chromeConflict = 'Chrome: another policy is in the way';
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
const firefoxHosts = GLib.path_get_dirname(firefoxManifest);
const wrapper = `${data}/andromeda/browser/andromeda-stash-host`;
const fixtureSource = `${root}/source with 'quote'`;
let now = 1_000_000;
let detected = null;
let chromiumDetected = null;
const appInstalls = new Set();
let detectionCalls = 0;
let firefoxProgram = `${systemRoot}/usr/bin/firefox`;
const options = {systemRoot, now: () => now, flatpakInfo: async () => {
    detectionCalls++;
    return detected;
}, flatpakAppInfo: async (_cancellable, appId) => appId === chromium ? chromiumDetected :
    appInstalls.has(appId) ? {arch: 'x86_64', branch: 'stable'} : null, findProgram: () => firefoxProgram};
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
assert(home === `${root}/system-home/user` && data === `${home}/test-data` &&
    config === `${root}/real-home/user/.config` &&
    root.startsWith(`${GLib.get_tmp_dir()}/andromeda-browser-test-`), 'A private HOME and XDG tree are required');

mkdir(brave);
mkdir(`${config}/mozilla`);
write(chromeManifest, '{"description":"foreign"}\n');
const linked = `${root}/linked`;
mkdir(linked);
file(`${config}/chromium`).make_symbolic_link(linked, null);
mkdir(`${config}/vivaldi`);
file(`${config}/vivaldi/NativeMessagingHosts`).make_symbolic_link(linked, null);
file(`${home}/.var`).make_symbolic_link(linked, null);
mkdir(`${linked}/app/${firefox}`);
detected = {arch: 'x86_64', branch: 'stable'};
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
const folderFirefox = read(firefoxManifest);
assert(mode(wrapper) === 0o755 && mode(braveManifest) === 0o644 &&
    exists(`${root}/real-home/user/test-data/andromeda/browser/andromeda-stash-host`),
'Folder installs work through a symlink above HOME and use the expected file modes');
assert(json(firefoxManifest).path === wrapper && mode(firefoxManifest) === 0o644 &&
    mode(firefoxHosts) === 0o755 && mode(`${home}/.mozilla`) === 0o755,
'A native XDG Firefox profile installs the wrapper manifest in real HOME');
remove(`${config}/chromium`);
remove(`${config}/vivaldi/NativeMessagingHosts`);
remove(`${home}/.var`);
detected = null;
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
const packagedWrapper = '#!/bin/sh\n# Andromeda Stash native messaging host\n';
function installPackagedWrapper(mode) {
    write(packageHost, packagedWrapper);
    file(packageHost).set_attribute_uint32('unix::mode', mode, Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
}
const chromeInstalled = lines => lines.some(line => /^Installed in .*\bChrome\b/u.test(line));
installPackagedWrapper(0o755);
const chromeCrx = 'usr/share/andromeda/browser/andromeda-stash.crx';
write(`${systemRoot}/${chromeCrx}`, 'fixture CRX');
write(`${systemRoot}/usr/share/google-chrome/extensions/${chromiumId}.json`,
    JSON.stringify({external_crx: `/${chromeCrx}`}));
const foreignChrome = read(chromeManifest);
remove(chromeManifest);
assert((await status()).split('\n').includes(chromeSetup), 'The old Chromium external JSON does not set up native Chrome');
const outdatedPolicy = JSON.parse(ownChromePolicy);
delete outdatedPolicy.ExtensionSettings[chromiumId].override_update_url;
write(chromePolicy, JSON.stringify(outdatedPolicy));
assert((await status()).split('\n').includes(chromeSetup), 'Chrome requires the policy to override the update URL');
write(chromePolicy, ownChromePolicy);
remove(packageHost);
assert((await status()).split('\n').includes(chromeSetup), 'The policy alone does not set up native Chrome');
installPackagedWrapper(0o644);
assert((await status()).split('\n').includes(chromeSetup), 'A packaged Chrome host without execute permission is incomplete');
installPackagedWrapper(0o755);
write(chromeManifest, foreignChrome);
const blockedChrome = 'Chrome: an old helper file is in the way';
const shadowed = (await status()).split('\n');
assert(shadowed.includes(blockedChrome) && !chromeInstalled(shadowed),
    'A foreign per-user Chrome host shadows the packaged host');
remove(chromeManifest);
assert(chromeInstalled((await status()).split('\n')), 'Chrome reports the packaged host without a user manifest');
const earlierChromePolicy = `${chromePolicies}/00-admin.json`;
write(earlierChromePolicy, '{"ExtensionSettings":{}}\n');
write(laterChromePolicy, '{"HomepageLocation":"https://example.com/ExtensionSettings"}\n');
assert(chromeInstalled((await status()).split('\n')), 'Earlier and unrelated Chrome policies leave Stash enabled');
write(laterChromePolicy, sitePolicy);
const sitePolicyStamp = stamp(laterChromePolicy);
const overriddenChrome = (await status()).split('\n');
assert(!chromeInstalled(overriddenChrome) && overriddenChrome.includes(chromeConflict) &&
    stamp(laterChromePolicy) === sitePolicyStamp && read(laterChromePolicy) === sitePolicy &&
    read(chromePolicy) === ownChromePolicy, 'A later Chrome ExtensionSettings policy is reported and preserved');
remove(earlierChromePolicy);
remove(laterChromePolicy);
const chromeHosts = GLib.path_get_dirname(chromeManifest);
remove(chromeHosts);
file(chromeHosts).make_symbolic_link(linked, null);
mkdir(`${config}/google-chrome-beta`);
const uncheckedChrome = (await status()).split('\n');
assert(uncheckedChrome.includes("Chrome: the helper file couldn't be checked") &&
    !chromeInstalled(uncheckedChrome),
'A symlinked user host directory prevents Chrome from reporting the packaged host, even with another profile');
remove(`${config}/google-chrome-beta`);
remove(chromeHosts);
write(chromeManifest, read(braveManifest));
remove(packageHost);
assert(chromeInstalled((await status()).split('\n')), 'An owned per-user manifest and executable wrapper set up native Chrome');
installPackagedWrapper(0o755);
const wrapperFile = file(wrapper);
wrapperFile.set_attribute_uint32('unix::mode', 0o644, Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
assert((await status()).includes(blockedChrome), 'A non-executable user helper shadows the packaged host');
remove(wrapper);
assert((await status()).includes(blockedChrome), 'An owned manifest with a missing helper shadows the packaged host');
write(chromeManifest, foreignChrome);
await sync();
assert(!exists(wrapper) && !exists(braveManifest) && !exists(firefoxManifest) && exists(chromeManifest),
    'A packaged install removes only the managed folder-install files');
const packagedXpi = '/usr/share/andromeda/browser/andromeda-stash.xpi';
const rpmPolicy = `${systemRoot}/etc/firefox/policies/policies.json`;
const nativeFirefoxInstalled = async () => (await status()).split('\n').some(line => /^Installed in .*\bFirefox\b/u.test(line));
const ownRpmPolicy = JSON.stringify({policies: {ExtensionSettings: {[id]: {
    installation_mode: 'normal_installed', install_url: `file://${packagedXpi}`,
}}}});
write(rpmPolicy, ownRpmPolicy);
write(`${systemRoot}/usr/share/mozilla/extensions/{ec8030f7-c20a-464f-9b0e-13a3a9e97384}/${id}.xpi`, 'old sideload');
assert(!await nativeFirefoxInstalled(), 'A sideloaded archive alone does not count as a policy install');
write(`${systemRoot}${packagedXpi}`, 'fixture XPI');
assert(await nativeFirefoxInstalled(), 'Packaged Firefox reports the policy and its XPI in the new location');
{
    const nativeProgram = firefoxProgram;
    firefoxProgram = null;
    assert(exists(`${home}/.mozilla`) && exists(`${config}/mozilla`) && !(await status()).includes('Firefox'),
        'Profile folders and the packaged policy are not evidence of a native Firefox');
    mkdir(`${systemRoot}/usr/lib64/firefox/defaults`);
    assert(!await nativeFirefoxInstalled(), 'A Firefox library folder that another package owns is not a native Firefox');
    for (const binary of [`${systemRoot}/usr/lib64/firefox/firefox`, `${systemRoot}/usr/lib/firefox/firefox`]) {
        write(binary, 'fixture binary');
        assert(await nativeFirefoxInstalled(), 'A native Firefox binary outside PATH counts as system Firefox');
        remove(binary);
    }
    const exported = `${systemRoot}/var/lib/flatpak/exports/bin/${firefox}`;
    write(exported, 'fixture launcher');
    firefoxProgram = `${root}/bin/firefox`;
    mkdir(`${root}/bin`);
    file(firefoxProgram).make_symbolic_link(exported, null);
    assert(!await nativeFirefoxInstalled(), 'A firefox command that resolves into the system Flatpak exports is not native');
    firefoxProgram = `${data}/flatpak/exports/bin/firefox`;
    assert(!await nativeFirefoxInstalled() && !exists(`${data}/flatpak`),
        'A firefox command in the per-user Flatpak exports is not native');
    remove(`${root}/bin/firefox`);
    remove(exported);
    for (const folder of ['exports/bin', 'exports', ''])
        remove(`${systemRoot}/var/lib/flatpak/${folder}`);
    firefoxProgram = nativeProgram;
    assert(await nativeFirefoxInstalled(), 'A firefox command outside Flatpak counts as system Firefox');
}
write(rpmPolicy, '{"policies":{"DisableTelemetry":true}}\n');
assert(!await nativeFirefoxInstalled() && (await status()).includes('Firefox: another policy is in the way'),
    'An existing admin policy without the Stash entry blocks packaged Firefox setup');
remove(packageHost);

for (const name of ['stash-sandbox-host.py', 'stashbus.py', 'manifest.firefox.json'])
    copy(name);
detected = {arch: 'x86_64', branch: 'test-branch'};
mkdir(app);
const syncWithInaccessibleSandbox = () => withFileMethod('query_info_async', (target, args, proceed) => {
    if (target.get_path() === app)
        throw new Error('Injected Firefox sandbox filesystem failure');
    return proceed();
}, () => sync(fixtureSource));
await syncWithInaccessibleSandbox();
assert(exists(wrapper) && json(braveManifest).path === wrapper,
    'An inaccessible Firefox sandbox does not block native Chromium-family host setup');
write(packageHost, packagedWrapper);
await syncWithInaccessibleSandbox();
assert(!exists(wrapper) && !exists(braveManifest) && exists(chromeManifest),
    'An inaccessible Firefox sandbox does not block native Chromium-family host cleanup');
remove(packageHost);

write(firefoxManifest, folderFirefox);
await sync(fixtureSource);
assert(read(wrapper).includes(GLib.shell_quote(`${fixtureSource}/stash-browser-host.js`)),
    'The per-user wrapper shell-quotes the extension path');
assert(exists(app) && json(legacy).path === `${sandbox}/andromeda-stash-host` &&
    read(sandboxConfigManifest) === read(legacy) && read(firefoxManifest) === read(legacy) &&
    mode(firefoxManifest) === 0o644, 'Flatpak Firefox replaces the owned wrapper manifest in real HOME');
remove(firefoxManifest);
remove(firefoxHosts);
remove(`${home}/.mozilla`);
await sync(fixtureSource);
assert(read(firefoxManifest) === read(legacy) && mode(firefoxHosts) === 0o755 && mode(`${home}/.mozilla`) === 0o755,
    'Firefox writes the real HOME manifest and creates both directories with mode 0755');
const firefoxStamp = stamp(firefoxManifest);
await sync(fixtureSource);
assert(stamp(firefoxManifest) === firefoxStamp, 'Folder setup never replaces the Flatpak manifest with its wrapper');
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

detected = null;
await sync(fixtureSource);
assert(exists(app) && read(firefoxManifest) === folderFirefox &&
    !(await status(fixtureSource)).includes('Firefox: waiting for the add-on to be signed'),
'A retained Flatpak app directory does not keep the sandbox manifest or status after uninstall');
detected = {arch: 'x86_64', branch: 'test-branch'};
await sync(fixtureSource);
assert(read(firefoxManifest) === read(legacy), 'Reinstalling Flatpak Firefox uses its sandbox host again');
write(packageHost, packagedWrapper);
await sync(fixtureSource);
assert(read(firefoxManifest) === read(legacy) && !exists(wrapper),
    'Packaged installs keep the sandbox manifest while Flatpak Firefox is installed');
detected = null;
await sync(fixtureSource);
assert(!exists(firefoxManifest) && exists(legacy), 'Packaged installs remove the stale real-home sandbox manifest');
write(firefoxManifest, '{"description":"foreign Firefox host"}\n');
await sync(fixtureSource);
assert(read(firefoxManifest) === '{"description":"foreign Firefox host"}\n', 'Setup preserves a foreign Firefox host');
await uninstallBrowserHosts();
assert(exists(firefoxManifest), 'Uninstall preserves a foreign Firefox host');
remove(firefoxManifest);
remove(packageHost);
detected = {arch: 'x86_64', branch: 'test-branch'};
await sync(fixtureSource);

const talk = `${STASH_BUS_NAME}=talk\n`;
assert(read(override) === `[Session Bus Policy]\n${talk}` && json(journal).createdFile &&
    json(journal).createdGroup && json(journal).status === 'applied', 'A new scoped override is journaled');
await uninstallBrowserHosts();
assert(!exists(override) && !exists(journal) && !exists(firefoxManifest),
    'Undo removes the override file and real-home manifest it created');
const original = '# user comment\n[Session Bus Policy]\n  org.example.Session = talk\n\n[Environment]\nA=1';
write(override, original);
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

const writeBytes = (path, bytes) => {
    mkdir(file(path).get_parent().get_path());
    GLib.file_set_contents(path, bytes);
};
function fakeXpi(version) {
    const name = new TextEncoder().encode('manifest.json');
    const body = new TextEncoder().encode(JSON.stringify({version}));
    const local = new Uint8Array(30 + name.length + body.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint32(18, body.length, true);
    lv.setUint32(22, body.length, true);
    lv.setUint16(26, name.length, true);
    local.set(name, 30);
    local.set(body, 30 + name.length);
    const cd = new Uint8Array(46 + name.length);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint32(20, body.length, true);
    cv.setUint32(24, body.length, true);
    cv.setUint16(28, name.length, true);
    cd.set(name, 46);
    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(8, 1, true);
    ev.setUint16(10, 1, true);
    ev.setUint32(12, cd.length, true);
    ev.setUint32(16, local.length, true);
    const out = new Uint8Array(local.length + cd.length + eocd.length);
    out.set(local, 0);
    out.set(cd, local.length);
    out.set(eocd, local.length + cd.length);
    return out;
}

detected = {arch: 'x86_64', branch: 'test-branch'};
if (exists(`${source}/browser/andromeda-stash.xpi`))
    copy('andromeda-stash.xpi');
else
    writeBytes(`${fixtureSource}/browser/andromeda-stash.xpi`, fakeXpi('1.0.3'));
{
    const signedVersion = xpiVersion(GLib.Bytes.new(GLib.file_get_contents(`${fixtureSource}/browser/andromeda-stash.xpi`)[1]));
    const archive = `${branch}/andromeda-stash-${signedVersion}.xpi`;
    const foreignConfigManifest = '{"description":"foreign Firefox XDG host"}\n';
    write(sandboxConfigManifest, foreignConfigManifest);
    await sync(fixtureSource);
    assert(read(sandboxConfigManifest) === foreignConfigManifest && exists(legacy) &&
        read(firefoxManifest) === read(legacy) && json(legacy).path === `${sandbox}/andromeda-stash-host` &&
        exists(archive) && read(override).includes(talk) && json(journal).status === 'applied' &&
        (await status(fixtureSource)).includes('Firefox: restart Firefox to finish'),
    'A foreign XDG manifest leaves both .mozilla manifests, policy, override and startup status working');
    remove(sandboxConfigManifest);
    await uninstallBrowserHosts();

    const sandboxPath = `${sandbox}/andromeda-stash-host`;
    const foreignBound = '{"description":"foreign bind-mount Firefox host"}\n';
    write(legacy, foreignBound);
    await sync(fixtureSource);
    assert(read(legacy) === foreignBound && json(firefoxManifest).path === sandboxPath &&
        read(sandboxConfigManifest) === read(firefoxManifest) && exists(wrapper) && exists(archive) &&
        read(override).includes(talk) && json(journal).status === 'applied',
    'A foreign bind-mount manifest keeps the real HOME sandbox manifest, policy and override in a folder install');
    write(packageHost, packagedWrapper);
    await sync(fixtureSource);
    assert(read(legacy) === foreignBound && json(firefoxManifest).path === sandboxPath && !exists(wrapper),
        'A foreign bind-mount manifest does not make a packaged install delete the real HOME manifest');
    remove(packageHost);
    write(legacy, read(firefoxManifest));
    write(firefoxManifest, foreignBound);
    await sync(fixtureSource);
    assert(read(firefoxManifest) === foreignBound && json(legacy).path === sandboxPath && exists(archive) &&
        json(journal).status === 'applied', 'A foreign real HOME manifest stays while the bind-mount copy keeps setup going');
    remove(firefoxManifest);
    await uninstallBrowserHosts();
    await withFileMethod('move_async', (_target, args, proceed) => {
        if (args[0].get_path() === legacy)
            throw new Error('Injected bind-mount manifest failure');
        return proceed();
    }, () => sync(fixtureSource));
    assert(!exists(legacy) && json(firefoxManifest).path === sandboxPath && exists(archive) &&
        read(override).includes(talk), 'A failed bind-mount manifest write keeps the real HOME manifest and setup going');
    await uninstallBrowserHosts();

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
    const ownFirefoxManifest = read(firefoxManifest);
    write(firefoxManifest, '{"description":"foreign"}\n');
    await sync(fixtureSource);
    assert(read(firefoxManifest) === '{"description":"foreign"}\n' &&
        (await status(fixtureSource)).includes('Firefox: restart Firefox to finish'),
    'A foreign real HOME manifest is preserved and the bind-mount copy keeps the status, as in setup');
    write(legacy, '{"description":"foreign"}\n');
    assert((await status(fixtureSource)).includes('Firefox: setup incomplete'), 'Two foreign .mozilla manifests are reported');
    write(legacy, ownFirefoxManifest);
    write(firefoxManifest, ownFirefoxManifest);
    now += 600_000;
    assert((await status(fixtureSource)).includes('Firefox') &&
        !(await status(fixtureSource)).includes('restart Firefox'), 'Restart hint expires exactly after ten minutes');
    file(sandboxPath).set_attribute_uint32('unix::mode', 0o644, Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
    assert((await status(fixtureSource)).includes('Firefox: setup incomplete'), 'A sandbox host that cannot run is reported');
    await sync(fixtureSource);
    assert(mode(sandboxPath) === 0o755 && !(await status(fixtureSource)).includes('setup incomplete'),
        'Setup restores the sandbox host mode');

    write(packageHost, packagedWrapper);
    const blockedSystem = (await status(fixtureSource)).split('\n');
    assert(blockedSystem.some(line => /^Installed in .*\bFirefox\b/u.test(line)) &&
        blockedSystem.includes('Firefox (system): another policy is in the way'),
    'A working Flatpak Firefox does not hide a conflicting packaged Firefox policy');
    const nativeProgram = firefoxProgram;
    firefoxProgram = null;
    const flatpakOnly = await status(fixtureSource);
    assert(/^Installed in .*\bFirefox\b/u.test(flatpakOnly) && !flatpakOnly.includes('Firefox (') &&
        !flatpakOnly.includes('another policy'), 'A Flatpak-only machine reports no system Firefox');
    firefoxProgram = nativeProgram;
    write(rpmPolicy, ownRpmPolicy);
    const statusWithout = async (path, cancellable = new Gio.Cancellable()) => {
        let lines;
        await withFileMethod('load_bytes_async', (target, _args, proceed) => {
            if (target.get_path() !== path)
                return proceed();
            if (cancellable !== readable)
                cancellable.cancel();
            throw new Error('Injected unreadable browser setup file');
        }, async () => {
            lines = (await browserHostStatus(fixtureSource, cancellable, options)).split('\n');
        });
        return lines;
    };
    const readable = new Gio.Cancellable();
    const firefoxInstalled = lines => lines.some(line => /^Installed in .*\bFirefox\b/u.test(line));
    const noOverride = await statusWithout(override, readable);
    assert(firefoxInstalled(noOverride) && noOverride.includes('Firefox (Flatpak): setup incomplete') &&
        noOverride.includes(blockedChrome), 'An unreadable Flatpak override leaves the system Firefox and Chromium results');
    const noPolicy = await statusWithout(rpmPolicy, readable);
    assert(firefoxInstalled(noPolicy) && noPolicy.includes('Firefox (system): setup incomplete') &&
        noPolicy.includes(blockedChrome), 'An unreadable system policy leaves the Flatpak Firefox and Chromium results');
    firefoxProgram = null;
    const onlyFlatpak = await statusWithout(override, readable);
    assert(!firefoxInstalled(onlyFlatpak) && onlyFlatpak.includes('Firefox: setup incomplete') &&
        onlyFlatpak.includes(blockedChrome), 'A failed check of the only Firefox uses the plain label');
    firefoxProgram = nativeProgram;
    let canceled = false;
    await statusWithout(override).catch(() => { canceled = true; });
    assert(canceled, 'A canceled Firefox status check still rejects');
    const foreignFile = `${branch}/user-policy.conf`;
    const ownedJson = read(policy);
    mkdir(systemPolicy);
    write(foreignFile, 'user policy\n');
    const blockedFlatpak = (await status(fixtureSource)).split('\n');
    assert(blockedFlatpak.some(line => /^Installed in .*\bFirefox\b/u.test(line)) &&
        blockedFlatpak.includes('Firefox (Flatpak): another policy is in the way'),
    'Packaged Firefox uses the shared sandbox host and status names the conflicting Flatpak policy');
    remove(packageHost);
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
        writeBytes(`${fixtureSource}/browser/andromeda-stash.xpi`, fakeXpi('1.0.3'));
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
    writeBytes(`${fixtureSource}/browser/andromeda-stash.xpi`, fakeXpi(nextVersion));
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

{
    const name = 'andromeda-stash.crx';
    if (exists(`${source}/browser/${name}`))
        copy(name);
    else
        write(`${fixtureSource}/browser/${name}`, 'fixture CRX');
    copy('manifest.chromium.json');
    const chromiumBase = `${data}/flatpak/extension/${chromium}.Extension.AndromedaStash`;
    const chromiumBranch = `${chromiumBase}/x86_64/1`;
    const chromiumMarker = `${chromiumBranch}/.andromeda-stash`;
    const chromiumOverride = `${data}/flatpak/overrides/${chromium}`;
    const chromiumJournal = `${data}/andromeda/browser/flatpak-chromium.json`;
    const mount = '/app/chromium/extensions/AndromedaStash';
    const external = `${chromiumBranch}/extensions/${chromiumId}.json`;
    const hostFile = `${chromiumBranch}/andromeda-stash-host`;
    const hostManifest = `${chromiumBranch}/native-messaging-hosts/${hostName}.json`;
    const browserFile = `${chromiumBranch}/${name}`;
    const ownerFile = `${chromiumBranch}/user-file`;

    detected = null;
    await sync(fixtureSource);
    assert(!exists(chromiumBase), 'No Chromium Flatpak setup without flatpak info');
    chromiumDetected = {arch: 'x86_64', branch: 'stable'};
    write(ownerFile, 'foreign');
    await sync(fixtureSource);
    assert(read(ownerFile) === 'foreign' && !exists(chromiumMarker) && !exists(chromiumOverride),
        'An existing unowned Chromium extension is left alone');
    await uninstallBrowserHosts();
    assert(read(ownerFile) === 'foreign', 'Uninstall leaves the unowned extension untouched');
    for (const path of [ownerFile, chromiumBranch, `${chromiumBase}/x86_64`, chromiumBase])
        remove(path);

    const failure = new Error('Injected Chromium setup failure');
    let caught;
    try {
        await withFileMethod('move_async', (_target, args, proceed) => {
            if (args[0].get_path() === hostManifest) {
                assert(exists(chromiumMarker), 'Claim the Chromium extension before copying files');
                throw failure;
            }
            return proceed();
        }, () => sync(fixtureSource));
    } catch (error) {
        caught = error;
    }
    assert(caught === failure && !exists(chromiumBase) && !exists(chromiumOverride) && !exists(chromiumJournal),
        'Incomplete Chromium extension setup rolls back owned files and directories');
    write(chromiumOverride, original);
    const beforeChromiumOverride = new Gio.Cancellable();
    await withFileMethod('move_async', (_target, args, proceed) => {
        if (args[0].get_path() === chromiumJournal) {
            const finish = args.at(-1);
            args[args.length - 1] = (...result) => {
                beforeChromiumOverride.cancel();
                finish(...result);
            };
        }
        return proceed();
    }, () => syncBrowserHosts(fixtureSource, beforeChromiumOverride, options));
    assert(read(chromiumOverride) === original && json(chromiumJournal).status === 'pending',
        'Chromium cancellation preserves a pending journal and leaves the override untouched');
    await sync(fixtureSource);
    assert(GLib.Bytes.new(GLib.file_get_contents(browserFile)[1])
        .equal(GLib.Bytes.new(GLib.file_get_contents(`${fixtureSource}/browser/${name}`)[1])) &&
        mode(browserFile) === 0o644, 'Install the shipped CRX unchanged');
    assert(json(external).external_crx === `${mount}/${name}` &&
        json(external).external_version === json(`${fixtureSource}/browser/manifest.chromium.json`).version,
    'Chromium discovers the bundled CRX at the merged extension mount');
    assert(mode(hostFile) === 0o755 && read(hostFile) === read(`${fixtureSource}/browser/stash-sandbox-host.py`) &&
        read(`${chromiumBranch}/stashbus.py`).startsWith('# Andromeda Stash sandbox host\n') &&
        json(hostManifest).path === `${mount}/andromeda-stash-host` &&
        JSON.stringify(json(hostManifest).allowed_origins) === JSON.stringify([`chrome-extension://${chromiumId}/`]),
    'Chromium has the sandbox host, bus module and allowed-origin manifest');
    assert(mode(chromiumJournal) === 0o600 && json(chromiumJournal).status === 'applied' &&
        json(chromiumJournal).original === original && read(chromiumOverride).includes(talk),
    'Chromium journals its own override and keeps existing permissions');
    const restartAt = now + 600_000;
    const deadline = [];
    const ready = await browserHostStatus(fixtureSource, new Gio.Cancellable(),
        {...options, onRestartUntil: until => deadline.push(until)});
    assert(ready.split('\n').includes('Chromium: restart Chromium to finish') && deadline.join() === String(restartAt),
        'Chromium gets a ten-minute restart hint on its first write');
    const chromiumStamp = stamp(chromiumMarker);
    now = restartAt - 1;
    await sync(fixtureSource);
    assert(stamp(chromiumMarker) === chromiumStamp && (await status(fixtureSource)).includes('restart Chromium'),
        'Repeated setup preserves the first-write timestamp');
    now = restartAt;
    const settled = await status(fixtureSource);
    assert(settled.split('\n').some(line => line.startsWith('Installed in ') && line.includes('Chromium')) &&
        !settled.includes('restart Chromium'), 'Chromium is listed as installed after ten minutes');
    let unreadable;
    await withFileMethod('load_bytes_async', (target, _args, proceed) => {
        if (target.get_path() !== chromiumOverride)
            return proceed();
        throw new Error('Injected unreadable browser setup file');
    }, async () => {
        unreadable = (await status(fixtureSource)).split('\n');
    });
    assert(unreadable.includes('Chromium: setup incomplete') && unreadable.includes(blockedChrome) &&
        !unreadable.some(line => line.startsWith('Installed in ') && line.includes('Chromium')),
    'An unreadable Flatpak Chromium override is reported and leaves the other results');
    write(chromiumOverride, read(chromiumOverride) + later);
    const {status: chromiumApplied, ...legacyChromiumJournal} = json(chromiumJournal);
    assert(chromiumApplied === 'applied', 'The existing Chromium journal name still records setup');
    write(chromiumJournal, JSON.stringify(legacyChromiumJournal));
    await uninstallBrowserHosts();
    assert(!exists(chromiumBase) && !exists(chromiumJournal) && read(chromiumOverride) === original + later,
        'Uninstall removes the owned Chromium extension and journals and preserves unrelated override edits');
    await sync(fixtureSource);
    write(hostManifest, '{"description":"foreign"}\n');
    await sync(fixtureSource);
    assert((await status(fixtureSource)).includes('Chromium: setup incomplete'), 'Modified host manifests are reported');
    await uninstallBrowserHosts();
    assert(read(hostManifest) === '{"description":"foreign"}\n' && !exists(chromiumMarker) && !exists(browserFile),
        'Uninstall removes only the Chromium files still matching the marker');
}

{
    const apps = chromiumApps.map(([label, appId, product]) => {
        const appRoot = `${home}/.var/app/${appId}`;
        const folder = `${appRoot}/data/andromeda-stash`;
        const profile = `${appRoot}/config/${product}`;
        return {
            label, appId, appRoot, folder, host: `${folder}/andromeda-stash-host`, crx: `${folder}/andromeda-stash.crx`,
            markerFile: `${folder}/.andromeda-stash`, client: `${folder}/stashbus.py`,
            external: `${profile}/External Extensions/${chromiumId}.json`,
            manifest: `${profile}/NativeMessagingHosts/${hostName}.json`,
            permissions: `${data}/flatpak/overrides/${appId}`,
            stateFile: `${data}/andromeda/browser/flatpak-${appId}.json`,
        };
    });
    const [flatpakBrave, edge, , chrome] = apps;
    const fixtureCrx = file(`${fixtureSource}/browser/andromeda-stash.crx`);
    const backup = file(`${fixtureSource}/browser/fixture.crx`);
    chromiumDetected = null;
    remove(wrapper);
    remove(chromeManifest);
    remove(`${config}/google-chrome/NativeMessagingHosts`);
    remove(`${config}/google-chrome`);
    remove(chromePolicy);
    await sync(fixtureSource);
    assert(apps.every(browser => !exists(browser.appRoot)), 'Absent browsers get no per-app folders');

    appInstalls.add(chrome.appId);
    fixtureCrx.move(backup, Gio.FileCopyFlags.NONE, null, null);
    try {
        await sync(fixtureSource);
        assert(exists(chrome.host) && !exists(chrome.crx), 'Flatpak Chrome sets up the host without a local CRX');
    } finally {
        backup.move(fixtureCrx, Gio.FileCopyFlags.NONE, null, null);
    }
    assert((await status(fixtureSource)).split('\n').includes(chromeSetup), 'Flatpak Chrome requires the managed policy');
    write(chromePolicy, JSON.stringify({ExtensionSettings: {[chromiumId]: {installation_mode: 'blocked'}}}));
    assert((await status(fixtureSource)).split('\n').includes(chromeSetup), 'A foreign Chrome policy does not satisfy setup');
    write(chromePolicy, ownChromePolicy);
    write(laterChromePolicy, '{"ExtensionSettings":{}}\n');
    const overriddenFlatpak = (await status(fixtureSource)).split('\n');
    assert(!chromeInstalled(overriddenFlatpak) && overriddenFlatpak.includes(chromeConflict),
        'A later policy also blocks Flatpak Chrome when native Chrome is absent');
    remove(laterChromePolicy);

    const failure = new Error('Injected Edge setup failure');
    appInstalls.add(edge.appId);
    let caught;
    try {
        await withFileMethod('move_async', (_target, args, proceed) => {
            if (args[0].get_path() === edge.manifest)
                throw failure;
            return proceed();
        }, () => sync(fixtureSource));
    } catch (error) {
        caught = error;
    }
    assert(caught === failure && !exists(edge.appRoot) && !exists(edge.stateFile) && !exists(edge.permissions),
        'An incomplete Edge setup rolls back writes in both the config and data folders');

    for (const {appId} of apps)
        appInstalls.add(appId);
    const foreignExternal = '{"external_crx":"foreign"}\n';
    write(flatpakBrave.external, foreignExternal);
    await sync(fixtureSource);
    assert(read(flatpakBrave.external) === foreignExternal && !exists(flatpakBrave.folder) &&
        !exists(flatpakBrave.stateFile), 'Setup preserves a foreign Flatpak external extension JSON');
    remove(flatpakBrave.external);
    await sync(fixtureSource);

    for (const browser of apps) {
        assert(mode(browser.host) === 0o755 && read(browser.host) === read(`${fixtureSource}/browser/stash-sandbox-host.py`) &&
            read(browser.client).startsWith('# Andromeda Stash sandbox host\n') && exists(browser.markerFile),
        `${browser.label} gets the owned sandbox host and bus module`);
        assert(mode(browser.manifest) === 0o644 && json(browser.manifest).path === browser.host &&
            JSON.stringify(json(browser.manifest).allowed_origins) === JSON.stringify([`chrome-extension://${chromiumId}/`]),
        `${browser.label} discovers its sandbox host in the default profile`);
        assert(read(browser.permissions) === `[Session Bus Policy]\n${talk}` && mode(browser.stateFile) === 0o600 &&
            json(browser.stateFile).status === 'applied', `${browser.label} gets its own override and applied journal`);
        if (browser === chrome) {
            assert(!exists(browser.crx) && !exists(browser.external), 'Chrome gets neither a CRX nor external JSON');
        } else {
            assert(GLib.Bytes.new(GLib.file_get_contents(browser.crx)[1])
                .equal(GLib.Bytes.new(GLib.file_get_contents(fixtureCrx.get_path())[1])) &&
                mode(browser.crx) === 0o644 && mode(browser.external) === 0o644 &&
                json(browser.external).external_crx === browser.crx &&
                json(browser.external).external_version === json(`${fixtureSource}/browser/manifest.chromium.json`).version,
            `${browser.label} gets the shipped CRX and versioned JSON with its absolute sandbox path`);
        }
    }
    write(`${systemRoot}/${localCrx}`, 'fixture native CRX');
    write(`${systemRoot}/usr/share/chromium/extensions/${chromiumId}.json`, JSON.stringify({external_crx: `/${localCrx}`}));
    mkdir(`${config}/google-chrome`);
    await sync(fixtureSource);
    const allInstalled = 'Installed in Brave, Chrome, Edge, and Vivaldi';
    let lines = (await status(fixtureSource)).split('\n');
    assert(lines[0] === allInstalled && apps.every(({label}) => lines.includes(`${label}: restart ${label} to finish`)),
        'Status lists Flatpak and native browsers once and gives each its restart hint');
    write(laterChromePolicy, '{"ExtensionSettings":{}}\n');
    lines = (await status(fixtureSource)).split('\n');
    assert(lines[0] === 'Installed in Brave, Edge, and Vivaldi' &&
        lines.filter(line => line === chromeConflict).length === 1 && !lines.includes('Chrome: restart Chrome to finish'),
    'The policy conflict is reported once when both Chrome installs are present');
    remove(laterChromePolicy);
    now += 600_000;
    await sync(fixtureSource);
    assert(!(await status(fixtureSource)).includes('restart'), 'Restart hints expire ten minutes after first setup');

    await withFileMethod('load_bytes_async', (target, _args, proceed) => {
        if (target.get_path() === edge.permissions)
            throw new Error('Injected unreadable browser setup file');
        return proceed();
    }, async () => {
        lines = (await status(fixtureSource)).split('\n');
    });
    assert(lines[0] === 'Installed in Brave, Chrome, and Vivaldi' && lines.includes('Edge: setup incomplete'),
        'A failed Edge status check preserves the other browser results');
    remove(`${config}/google-chrome/NativeMessagingHosts/${hostName}.json`);
    remove(`${config}/google-chrome/NativeMessagingHosts`);
    remove(`${config}/google-chrome`);
    file(chrome.host).set_attribute_uint32('unix::mode', 0o644, Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
    lines = (await status(fixtureSource)).split('\n');
    assert(lines[0] === 'Installed in Brave, Edge, and Vivaldi' && lines.includes(chromeSetup),
        'A non-executable Chrome Flatpak host leaves Chrome incomplete with the policy present');
    write(edge.manifest, 'foreign host manifest');
    const originalBraveOverride = read(flatpakBrave.permissions);
    const braveJournalStamp = stamp(flatpakBrave.stateFile);
    const malformed = 'not an override key file\n';
    write(flatpakBrave.permissions, malformed);
    const failureMessage = await uninstallBrowserHosts().then(() => '', error => error.message);
    assert(failureMessage.startsWith('Could not clean up Flatpak browser integration (Brave:') &&
        stamp(flatpakBrave.stateFile) === braveJournalStamp && read(flatpakBrave.permissions) === malformed &&
        apps.filter(browser => browser !== flatpakBrave).every(browser => !exists(browser.folder) &&
            !exists(browser.permissions) && !exists(browser.stateFile)),
    'Cleanup reports a malformed Brave override after removing the other apps and preserves the journal for retry');
    write(flatpakBrave.permissions, originalBraveOverride);
    await uninstallBrowserHosts();
    assert(apps.every(browser => !exists(browser.folder) && !exists(browser.stateFile) && !exists(browser.permissions) &&
        !exists(browser.external)) && apps.filter(browser => browser !== edge).every(browser => !exists(browser.manifest)) &&
        read(edge.manifest) === 'foreign host manifest' && read(chromePolicy) === ownChromePolicy,
    'Uninstall keeps foreign files and the system policy while removing each app’s owned files and override');
}

{
    const configPath = `${home}/.config`;
    const bravePath = `${configPath}/BraveSoftware`;
    const varApp = `${home}/.var/app`;
    const userApp = `${data}/flatpak/app`;
    const systemApp = '/var/lib/flatpak/app';
    const userStamp = `${data}/flatpak/.changed`;
    const systemStamp = '/var/lib/flatpak/.changed';
    const folders = new Set([configPath, varApp, userApp, systemApp]);
    const monitors = new Map();
    const timers = new Map();
    const {CREATED, MOVED_IN, CHANGED, CHANGES_DONE_HINT, DELETED} = Gio.FileMonitorEvent;
    let syncs = 0;
    let serial = 0;
    let stop;
    const timeoutAdd = GLib.timeout_add;
    const sourceRemove = GLib.source_remove;
    GLib.timeout_add = (_priority, milliseconds, callback) => {
        assert(milliseconds === 2000, 'Allow browser setup two seconds to finish');
        timers.set(++serial, callback);
        return serial;
    };
    GLib.source_remove = id => timers.delete(id);
    const mockMonitor = (target, directory) => {
        const monitor = {
            connect(signal, callback) {
                assert(signal === 'changed', 'Watch file changes');
                this.emit = (name, event) => callback(this, directory ? target.get_child(name) : target, null, event);
                return 1;
            },
            disconnect(id) {
                assert(id === 1, 'Disconnect the monitor signal on stop');
                this.emit = null;
            },
            cancel() { this.cancelled = true; },
        };
        monitors.set(target.get_path(), monitor);
        return monitor;
    };
    try {
        await withFileMethod('query_file_type', target => folders.has(target.get_path())
            ? Gio.FileType.DIRECTORY : Gio.FileType.UNKNOWN, () =>
            withFileMethod('monitor_directory', (target, [flags]) => {
                assert(flags === Gio.FileMonitorFlags.WATCH_MOVES, 'Directory monitors receive moved-in events');
                return mockMonitor(target, true);
            }, () => withFileMethod('monitor_file', target => mockMonitor(target, false), () => {
                stop = watchBrowserInstalls(() => syncs++);
                assert(monitors.size === 6 && monitors.has(userApp) && !monitors.has(bravePath) &&
                    monitors.has(userStamp) && monitors.has(systemStamp),
                'Monitor existing roots, including the XDG data app directory, and both stamps');
                const profile = monitors.get(configPath);
                profile.emit('unknown-browser', CREATED);
                profile.emit('google-chrome', CHANGED);
                assert(timers.size === 0, 'Ignore unrelated names and events');
                profile.emit('google-chrome-beta', CREATED);
                assert(timers.has(1), 'Watch for newly created browser profiles');
                profile.emit('mozilla', MOVED_IN);
                assert(timers.size === 1 && timers.has(2), 'Coalesce Firefox and Chromium-family profiles');
                folders.add(bravePath);
                profile.emit('BraveSoftware', CREATED);
                assert(monitors.has(bravePath), 'Monitor BraveSoftware as soon as it appears');
                monitors.get(bravePath).emit('Brave-Browser-Nightly', MOVED_IN);
                monitors.get(varApp).emit(firefox, CREATED);
                monitors.get(systemApp).emit(chromium, MOVED_IN);
                monitors.get(userApp).emit(firefox, CREATED);
                assert(syncs === 0 && timers.size === 1 && timers.has(7), 'Brave and Flatpak installs restart the same timeout');
                monitors.get(userStamp).emit(null, DELETED);
                assert(timers.has(7), 'Ignore stamp deletion');
                monitors.get(userStamp).emit(null, CREATED);
                assert(timers.size === 1 && timers.has(8), 'A newly created deployment stamp restarts the timeout');
                monitors.get(systemStamp).emit(null, CHANGED);
                assert(timers.size === 1 && timers.has(9), 'A changed deployment stamp restarts the timeout');
                monitors.get(userStamp).emit(null, CHANGES_DONE_HINT);
                assert(timers.size === 1 && timers.has(10), 'Deployment completion restarts the timeout');
                assert(timers.get(10)() === GLib.SOURCE_REMOVE && syncs === 1, 'Updates trigger one sync after the debounce');
                timers.delete(10);
                for (const [, appId] of chromiumApps) {
                    const next = serial + 1;
                    monitors.get(userApp).emit(appId, MOVED_IN);
                    assert(timers.size === 1 && timers.has(next), `Watch Flatpak installs of ${appId}`);
                }
                monitors.get(systemStamp).emit(null, CHANGED);
                stop();
                assert(timers.size === 0 && [...monitors.values()].every(monitor => monitor.cancelled && !monitor.emit),
                    'Stop removes the pending timeout and cancels every monitor');
            })));
    } finally {
        stop?.();
        GLib.timeout_add = timeoutAdd;
        GLib.source_remove = sourceRemove;
    }
}
print('Flatpak Chromium install, ownership, status and browser install monitors passed.');
