// No display, browser or session bus: real scratch processes and the overlay's startup methods.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {ASSISTANTS} from '../lib/assistants.js';
import {clearChromiumOrphan, hasChromiumProfile} from '../lib/chromiumOrphan.js';

const assert = (condition, message) => {
    if (!condition)
        throw new Error(message);
};
const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const read = path => new TextDecoder().decode(root.resolve_relative_path(path).load_contents(null)[1]);

{
    const source = read('magic-pointer-chromium.js');
    const {siteIconPng, rankedIcons} = new Function('GLib',
        `${source.slice(source.indexOf('const ICON_LIMIT'), source.indexOf('function requestUrl'))}
        return {siteIconPng, rankedIcons};`)(GLib);
    const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    const svg = new TextEncoder().encode('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"/>');
    const ico = new Uint8Array(22 + png.length);
    ico.set([0, 0, 1, 0, 1, 0, 48, 48]);
    const view = new DataView(ico.buffer);
    view.setUint32(14, png.length, true);
    view.setUint32(18, 22, true);
    ico.set(png, 22);
    assert(siteIconPng(png) === png, 'PNG site icon stays supported');
    assert(siteIconPng(ico)?.every((byte, index) => byte === png[index]), 'ICO can supply an embedded PNG');
    assert(siteIconPng(svg) === null, 'SVG bytes are rejected even when the link did not declare SVG');
    const oversized = new Uint8Array(1024 * 1024 + 1);
    oversized.set(png);
    assert(siteIconPng(oversized) === null, 'oversized PNG icon is rejected');
    assert(rankedIcons([
        {url: 'https://example.org/a.svg?v=1', type: '', sizes: 'any', media: ''},
        {url: 'https://example.org/icon', type: 'image/svg+xml', sizes: 'any', media: ''},
        {url: 'https://example.org/a.png', type: 'image/png', sizes: '48x48', media: ''},
    ]).map(icon => icon.url).join() === 'https://example.org/a.png', 'declared SVG candidates are skipped');

    const dataDir = GLib.dir_make_tmp('mp-site-icon-XXXXXX');
    const cache = `${dataDir}/andromeda/assistant-icons`;
    const applications = `${dataDir}/applications`;
    const shortcut = name => `${applications}/org.gnome.Andromeda.MagicPointer.${name}.desktop`;
    const extensionPath = root.get_path();
    const desktop = read('lib/magicPointerDesktopEntry.js');
    let browser = null;
    const ensureDesktopEntry = new Function('Gio', 'GLib', 'ASSISTANTS', 'findChromiumBrowser', 'magicPointerEngine',
        desktop.replace(/^import .*;\n/gm, '').replace(/^export /gm, '') + '\nreturn ensureDesktopEntry;')(
        Gio, Object.create(GLib, {get_user_data_dir: {value: () => dataDir}}), ASSISTANTS, () => browser,
        choice => choice === 'webkit' ? {engine: 'webkit'} : browser && {engine: 'chromium'});
    const ensure = choice => ensureDesktopEntry(extensionPath, {get_string: () => choice}, null);
    const exec = 'xdg-open https://gemini.google.com/app';
    const wmClass = 'brave-gemini.google.com__app-Default';
    const readEntry = name => {
        const entry = new GLib.KeyFile();
        entry.load_from_file(shortcut(name), GLib.KeyFileFlags.KEEP_TRANSLATIONS);
        return key => entry.get_string('Desktop Entry', key);
    };
    try {
        GLib.mkdir_with_parents(cache, 0o700);
        GLib.mkdir_with_parents(applications, 0o700);
        GLib.file_set_contents(`${cache}/gemini.svg`, svg);
        GLib.file_set_contents(shortcut('Gemini'), '[Desktop Entry]\nType=Application\nName=Gemini\n' +
            `Icon=${cache}/gemini.svg\nExec=${exec}\nStartupWMClass=${wmClass}\nName[fr]=Gemini épinglé\n`);
        await ensure('webkit');
        assert(readEntry('Gemini')('Icon') === `${extensionPath}/icons/magic-pointer.svg`,
            'WebKit refreshes an existing pinned shortcut to the bundled icon');
        assert(!GLib.file_test(shortcut('Claude'), GLib.FileTest.EXISTS), 'WebKit leaves missing shortcuts absent');

        GLib.file_set_contents(`${cache}/gemini.png`, png);
        await ensure('chromium');
        const pinned = readEntry('Gemini');
        assert(pinned('Icon') === `${cache}/gemini.png`, 'a missing Chromium browser still refreshes the shortcut to PNG');
        assert(pinned('Exec') === exec && pinned('StartupWMClass') === wmClass && pinned('Name[fr]') === 'Gemini épinglé',
            'the icon refresh preserves the other pinned shortcut fields');
        assert(!GLib.file_test(shortcut('Claude'), GLib.FileTest.EXISTS), 'missing Chromium leaves missing shortcuts absent');

        browser = {executable: '/usr/bin/brave-browser'};
        await ensure('chromium');
        assert(readEntry('Claude')('StartupWMClass') === 'brave-claude.ai__new-Default', 'Chromium creates missing shortcuts');
        print('Chromium site icons: bounded PNG and embedded ICO PNG, SVG rejection and pinned shortcut refresh PASS');
    } finally {
        for (const name of ['Web', ...ASSISTANTS.map(provider => provider.name)])
            GLib.unlink(shortcut(name));
        GLib.rmdir(applications);
        GLib.unlink(`${cache}/gemini.png`);
        GLib.unlink(`${cache}/gemini.svg`);
        GLib.rmdir(cache);
        GLib.rmdir(`${dataDir}/andromeda`);
        GLib.rmdir(dataDir);
    }
}

const directory = GLib.dir_make_tmp('mp-chromium-start-XXXXXX');
const profile = `${directory}/profile with spaces`;
GLib.mkdir_with_parents(profile, 0o700);
const argument = `--user-data-dir=${profile}`;
for (const cmdline of [`browser\0${argument}\0--app=http://127.0.0.1\0`,
    `browser ${argument} --app=http://127.0.0.1\0\0`, `browser ${argument}`])
    assert(hasChromiumProfile(cmdline, profile), 'exact NUL/space-joined profile must match');
for (const cmdline of [`browser\0${argument}-other\0`, `browser ${argument}/child --app=x`,
    `browser --other=${argument}`, `browser\0--other=${argument}\0`,
    `browser\0prefix ${argument} suffix\0--app=x\0`, 'browser\0--user-data-dir=/other\0', ''])
    assert(!hasChromiumProfile(cmdline, profile), `must reject a non-argument or different profile: ${cmdline}`);

const lock = Gio.File.new_for_path(`${profile}/SingletonLock`);
const processes = [];
const startedProfiles = new Map();
const signals = [];
const spawn = (path, ignoreTerm = false, changeProfile = null) => {
    const replacement = "import signal\nsignal.signal(signal.SIGTERM, signal.SIG_IGN)\nwhile True: signal.pause()";
    const handler = changeProfile
        ? `lambda *_: os.execv(sys.executable, [sys.executable, '-I', '-c', ${JSON.stringify(replacement)}, ${JSON.stringify(`--user-data-dir=${changeProfile}`)}])`
        : `signal.SIG_IGN if ${ignoreTerm ? 'True' : 'False'} else signal.SIG_DFL`;
    const process = Gio.Subprocess.new(['python3', '-I', '-c',
        `import os, signal, sys\nsignal.signal(signal.SIGTERM, ${handler})\nprint('ready', flush=True)\nwhile True: signal.pause()`,
        `--user-data-dir=${path}`], Gio.SubprocessFlags.STDOUT_PIPE);
    processes.push(process);
    const input = new Gio.DataInputStream({base_stream: process.get_stdout_pipe()});
    assert(input.read_line_utf8(null)[0] === 'ready', 'scratch process must install its signal handler first');
    input.close(null);
    const [, bytes] = GLib.file_get_contents(`/proc/${process.get_identifier()}/cmdline`);
    startedProfiles.set(Number(process.get_identifier()), hasChromiumProfile(new TextDecoder().decode(bytes), profile));
    return process;
};
const setLock = (process, host = GLib.get_host_name()) => {
    if (lock.query_exists(null) || GLib.file_test(lock.get_path(), GLib.FileTest.IS_SYMLINK))
        lock.delete(null);
    lock.make_symbolic_link(`${host}-${process.get_identifier()}`, null);
};
const reportedSignal = (pid, signal) => {
    // Pids recorded at spawn: GSubprocess reaps a killed child on GLib's worker thread, so
    // get_identifier() can already be null here.
    assert(startedProfiles.has(pid), 'only a pid this test started may be signaled');
    assert(startedProfiles.get(pid), 'every signaled pid must have started with the exact profile');
    signals.push(signal);
};
try {
    assert(!clearChromiumOrphan(profile, reportedSignal), 'missing lock must do nothing');
    const unrelated = spawn(`${profile}-other`);
    setLock(unrelated);
    assert(!clearChromiumOrphan(profile, reportedSignal) && !signals.length, 'a different profile must never be signaled');
    const orphan = spawn(profile, true);
    setLock(orphan, 'another-host');
    assert(!clearChromiumOrphan(profile, reportedSignal), 'a foreign host lock must not be used');
    setLock(orphan);
    const before = GLib.get_monotonic_time();
    assert(clearChromiumOrphan(profile, reportedSignal), 'our orphan must be cleared');
    assert(signals.join() === 'TERM,KILL', 'unresponsive orphan needs TERM then KILL');
    assert(GLib.get_monotonic_time() - before >= 2 * 1000000, 'escalation must wait two seconds');
    orphan.wait(null);
    assert(orphan.get_if_signaled() && orphan.get_term_sig() === 9, 'orphan must have exited on SIGKILL');
    assert(!clearChromiumOrphan(profile, reportedSignal), 'a stale lock to the reaped pid must be harmless');
    const changed = spawn(profile, false, `${profile}-changed`);
    setLock(changed);
    assert(clearChromiumOrphan(profile, reportedSignal), 'profile-changing process initially qualifies');
    assert(signals.join() === 'TERM,KILL,TERM', 'a changed profile must prevent SIGKILL');
    const [, cmdline] = GLib.file_get_contents(`/proc/${changed.get_identifier()}/cmdline`);
    assert(hasChromiumProfile(new TextDecoder().decode(cmdline), `${profile}-changed`), 'process must survive with its new profile');
    print('Chromium orphan: exact argv/title matching, missing/foreign/mismatched/stale locks, 2 s escalation and profile recheck PASS');
} finally {
    for (const process of processes) {
        // All of these pids were directly started above; no process scan or pkill.
        if (process.get_identifier() !== null)
            process.force_exit();
        process.wait(null);
    }
    if (GLib.file_test(lock.get_path(), GLib.FileTest.IS_SYMLINK))
        lock.delete(null);
    Gio.File.new_for_path(profile).delete(null);
    Gio.File.new_for_path(directory).delete(null);
}

const overlaySource = read('features/magicPointerOverlay.js');
const source = overlaySource.slice(overlaySource.indexOf('export class ')).replace('export class ', 'return class ');
const warnings = [];
const url = 'http://127.0.0.1';
const launchContext = {};
const browserLaunches = [];
const gio = {AppInfo: {
    launch_default_for_uri_async(uri, context) { browserLaunches.push({uri, context}); },
}};
const st = {Clipboard: {get_default: () => ({set_text() {}})}, ClipboardType: {CLIPBOARD: 0}};
const shell = {
    get_current_time: () => 42,
    create_app_launch_context(time, workspace) {
        assert(time === 42 && workspace === -1, 'browser fallback uses the Shell time and default workspace');
        return launchContext;
    },
};
const MagicPointerOverlay = new Function('GLib', 'ASSISTANTS', 'console', 'Gio', 'St', 'Main', 'global', source)(
    GLib, [{id: 'gemini'}], {warn: message => warnings.push(message)}, gio, st, {notify() {}}, shell);

function fixture(webkitReady = true) {
    const overlay = new MagicPointerOverlay({}, {get_string: () => 'auto'});
    const spawns = [];
    let response;
    overlay._monitor = {index: 0};
    overlay._webWindowRect = () => ({x: 100, y: 100, width: 640, height: 845});
    overlay._readClipboardText = () => Promise.resolve(null);
    overlay._watchWebWindow = () => {};
    overlay._closeHelperStreams = () => {};
    overlay._stopWebHelper = () => {
        if (overlay._webHelper) {
            overlay._webHelper.stopped = true;
            overlay._webHelper.requests.clear();
        }
        overlay._webHelper = null;
    };
    overlay._startWebHelper = engine => {
        spawns.push(engine);
        const helper = {engine, requests: new Map(),
            output: {write_all_async(_bytes, _priority, _cancel, callback) { callback(this, {}); },
                write_all_finish() {}}};
        overlay._webHelper = helper;
        if (engine === 'chromium' && response === 'timeout') {
            helper.ready = Promise.resolve(false);
        } else {
            let read = false;
            helper.input = {
                read_line_async(_priority, _cancel, callback) {
                    if (!read) {
                        read = true;
                        callback(this, {});
                    }
                },
                read_line_finish_utf8: () => [JSON.stringify(engine === 'chromium' ? response : {webkit: webkitReady})],
            };
            helper.ready = new Promise(resolve => {
                helper.resolveReady = ready => {
                    helper.resolveReady = null;
                    resolve(ready);
                };
            });
            overlay._readWebHelper(helper);
        }
        return helper;
    };
    return {overlay, async send(message) {
        overlay._stopWebHelper();
        response = message;
        const before = spawns.length;
        await overlay._launchWeb({provider: 'gemini', text: 'fixture', url, images: []});
        return spawns.slice(before).join();
    }};
}

const absent = fixture();
assert(await absent.send({engine: null, reason: 'not-found'}) === 'chromium,webkit', 'not-found falls back');
assert(absent.overlay._chromiumUnavailable && await absent.send('timeout') === 'webkit', 'not-found persists for the session');
const transient = fixture();
const failed = {engine: null, reason: 'start-failed'};
assert(await transient.send(failed) === 'chromium,webkit' && !transient.overlay._chromiumUnavailable, 'first failed start must be transient');
assert(await transient.send('timeout') === 'chromium,webkit' && !transient.overlay._chromiumUnavailable, 'ready timeout must allow Chromium next time');
assert(await transient.send({engine: 'chromium', pid: 123}) === 'chromium' &&
    transient.overlay._chromiumStartFailures === 0, 'a ready Chromium resets consecutive failures');
for (let count = 1; count <= 3; count++) {
    assert(await transient.send(failed) === 'chromium,webkit', 'each failed hand-off falls back');
    assert(transient.overlay._chromiumStartFailures === count &&
        Boolean(transient.overlay._chromiumUnavailable) === (count === 3), 'only the third consecutive start-failed disables Chromium');
}
assert(await transient.send(failed) === 'webkit' && warnings.length === 1, 'session fallback warns once');
print('Chromium startup: not-found, transient start-failed/timeout, successful reset, third failure and one warning PASS');

assert(await fixture(false).send(failed) === 'chromium,webkit', 'try both helpers before launching the default browser');
assert(browserLaunches.length === 1 && browserLaunches[0].uri === url && browserLaunches[0].context === launchContext,
    'default browser fallback receives the Shell launch context');
print('Glint default browser fallback: Shell launch context PASS');
