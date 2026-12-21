// No display, browser or session bus: real scratch processes and the overlay's startup methods.
import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';

import {ASSISTANTS, WEB_ASSISTANTS} from '../lib/assistants.js';
import {LOCAL_IMAGE_LIMIT} from '../lib/localModelHandoff.js';
import {AssistantDesktopEntries, desktopEntryBrowser, ensureDesktopEntry} from '../lib/magicPointerDesktopEntry.js';
import {chromiumProcessEntries, clearChromiumOrphan, hasChromiumProfile, hostPidFor} from '../lib/chromiumOrphan.js';
import {FLATPAK_BROWSERS} from '../lib/compatibility.js';
import {removeTempTree} from './temp-dir-test-utils.js';

const assert = (condition, message) => {
    if (!condition)
        throw new Error(message);
};
const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const read = path => new TextDecoder().decode(root.resolve_relative_path(path).load_contents(null)[1]);

async function checkRegistration(entries, applications, brave) {
    const tick = () => new Promise(resolve => GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
        resolve();
        return GLib.SOURCE_REMOVE;
    }));
    let changed, app, lookup, waits = 0;
    const system = {
        lookup_startup_wmclass(value) { lookup = value; return app; },
        lookup_app(value) { lookup = value; return app; },
        connect(name, callback) {
            assert(name === 'installed-changed' && !changed, 'Only one app cache listener while waiting');
            changed = callback;
            waits++;
            return 1;
        },
        disconnect(id) {
            assert(id === 1 && changed, 'Remove the app cache listener once');
            changed = null;
        },
    };
    const writes = [];
    let browser = brave, resolutions = 0, finish;
    const desktop = new AssistantDesktopEntries(system, (_cancellable, selected) => new Promise(resolve => {
        writes.push(selected);
        finish = resolve;
    }), () => {
        resolutions++;
        return browser;
    });
    const registeredApp = ({id}) => {
        const info = GioUnix.DesktopAppInfo.new_from_filename(`${applications}/${id}`);
        return {get_id: () => id, get_name: () => info.get_name(), get_app_info: () => info};
    };
    const gemini = WEB_ASSISTANTS.find(item => item.id === 'gemini');
    try {
        desktop.queue();
        for (const [engine, provider, key, logo] of [
            ['chromium', 'gemini', 'brave-gemini.google.com__app-Default', 'assistants/gemini'],
            ['chromium', 'chatgpt', 'brave-chatgpt.com__-Default', 'assistants/chatgpt-app'],
            ['chromium', 'claude', 'brave-claude.ai__new-Default', 'assistants/claude'],
            ['local', 'local', 'org.gnome.Andromeda.MagicPointer.Local.desktop', 'assistants/local'],
            ['webkit', 'gemini', 'org.gnome.Andromeda.MagicPointer.Web.desktop', 'magic-pointer'],
        ]) {
            const assistant = ASSISTANTS.find(item => item.id === provider);
            app = null;
            let ready = false;
            const launch = desktop.prepare(engine, assistant).then(() => { ready = true; });
            await tick();
            if (engine === 'chromium' && provider === 'gemini') {
                assert(writes.length === 1 && writes[0] === brave && !changed && !ready,
                    'Early launch waits for the queued write with the selected browser');
                finish(entries);
                await tick();
            }
            assert(!ready && lookup === key && changed, `${provider} waits for its Shell lookup after the file exists`);
            const current = registeredApp(entries.get(engine === 'webkit' ? engine : provider));
            assert(current.get_app_info().get_icon().to_string() === `${root.get_path()}/icons/${logo}.svg`, `${provider} bundled logo`);
            app = {get_id: () => 'other.desktop'};
            changed();
            app = {...current, get_name: () => 'Old name'};
            changed();
            app = {...current, get_app_info: () => ({get_icon: () => Gio.icon_new_for_string('/old/icons/magic-pointer.svg')})};
            changed();
            await tick();
            assert(!ready && changed, `${provider} ignores unrelated changes, stale names and the old Glint icon`);
            app = current;
            changed();
            await launch;
            assert(ready && !changed, `${provider} launches as soon as Shell acknowledges its identity`);
            await desktop.prepare(engine, assistant);
            assert(!changed && writes.length === 1, 'A warm launch needs no write or signal');
        }
        const chrome = {executable: '/usr/bin/chromium', name: 'Chromium'};
        browser = chrome;
        resolutions = 0;
        const helper = {browser: brave};
        app = registeredApp(entries.get('gemini'));
        desktop.queue();
        const reuse = desktop.prepare('chromium', gemini, helper);
        await tick();
        assert(writes.length === 2 && writes[1] === brave, 'A hand-off to the running helper writes for that helper’s browser');
        finish(entries);
        assert(await reuse === brave && !resolutions, 'A running helper ignores the changed default');

        app = null;
        const restart = desktop.prepare('chromium', gemini, helper);
        await tick();
        assert(changed && !resolutions, 'A running helper waits on its original class');
        helper.exited = true;
        app = registeredApp(entries.get('gemini'));
        changed();
        await tick();
        assert(writes.length === 3 && writes[2] === chrome && !changed, 'A fresh helper rewrites the old browser class');
        browser = brave;
        const updated = await ensureDesktopEntry(root.get_path(), writes[2], null);
        app = null;
        finish(updated);
        await tick();
        assert(changed && lookup === 'chrome-gemini.google.com__app-Default', 'Wait for the new class after the rewrite');
        app = registeredApp(updated.get('gemini'));
        changed();
        assert(await restart === chrome && resolutions === 1, 'The helper gets the same browser even if the default changes during registration');

        browser = {executable: '/var/lib/flatpak/exports/bin/org.chromium.Chromium', flatpak: 'org.chromium.Chromium'};
        const flatpak = desktop.prepare('chromium', gemini);
        await tick();
        assert(writes.length === 4 && writes[3] === browser, 'A Flatpak with the same class still needs its own desktop ID');
        const sandboxed = await ensureDesktopEntry(root.get_path(), writes[3], null);
        finish(sandboxed);
        await tick();
        assert(changed, 'The native desktop ID cannot satisfy the Flatpak registration');
        app = registeredApp(sandboxed.get('gemini'));
        changed();
        assert(await flatpak === browser, 'The Flatpak launcher and app ID reach the helper together');

        // The queued idle runs at low priority, so wait below it.
        browser = brave;
        resolutions = 0;
        desktop.queue();
        await new Promise(resolve => GLib.idle_add(GLib.PRIORITY_LOW + 1, () => {
            resolve();
            return GLib.SOURCE_REMOVE;
        }));
        assert(writes.length === 5 && writes[4] === brave && resolutions === 1,
            'A later icon update asks for the browser again: no launch leaves its choice behind');
        finish(sandboxed);
        const running = {browser: brave};
        assert(desktopEntryBrowser('auto', running, () => chrome) === brave &&
            desktopEntryBrowser('chromium', running, () => chrome) === brave,
        'Icon updates follow the running Chromium helper, whichever Local or WebKit helper exits meanwhile');
        assert(desktopEntryBrowser('auto', {browser: brave, exited: true}, () => chrome) === chrome &&
            desktopEntryBrowser('auto', undefined, () => null) === null,
        'Without a running Chromium helper the current default decides');
        assert(desktopEntryBrowser('webkit', running, () => chrome) === null, 'WebKit only refreshes the icons of existing shortcuts');

        browser = null;
        assert(await desktop.prepare('chromium', gemini) === null, 'A missing browser bypasses the cached Chromium identity');
        app = null;
        const cancelled = desktop.prepare('webkit', gemini);
        await tick();
        assert(changed && lookup === 'org.gnome.Andromeda.MagicPointer.Web.desktop', 'The fallback waits for WebKit registration');
        desktop.destroy();
        await cancelled;
        assert(!changed, 'Shutdown releases a pending launch and disconnects the listener');
        desktop.queue();
        assert(!desktop._idle, 'A late icon update cannot schedule an idle after shutdown');
    } finally {
        desktop.destroy();
    }
    // The real ten seconds, shortened: a second launch must not pay them again.
    const impatient = new AssistantDesktopEntries(system, () => Promise.resolve(entries), () => brave, 20);
    try {
        const local = ASSISTANTS.find(item => item.id === 'local');
        app = null;
        waits = 0;
        await impatient.prepare('local', local);
        assert(waits === 1 && !changed, 'An entry Shell never registers releases the launch at the cap');
        await impatient.prepare('local', local);
        assert(waits === 1, 'The same unregistered entry does not delay the next launch');
        const other = impatient.prepare('webkit', gemini);
        await tick();
        assert(waits === 2 && changed, 'Another entry still gets its own wait');
        impatient.destroy();
        await other;
    } finally {
        impatient.destroy();
    }
    print('Glint desktop registration: five identities, changed default, helper reuse, WebKit fallback, wait cap and shutdown PASS');
}

{
    // Discovery would report not-found. A supplied browser reaches the forced
    // startup failure without ever starting a real browser.
    const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE});
    launcher.setenv('ANDROMEDA_PRETEND', 'no-chromium', true);
    launcher.setenv('ANDROMEDA_MAGIC_POINTER_WEB_TEST', 'local-fixtures', true);
    launcher.setenv('ANDROMEDA_MAGIC_POINTER_CHROMIUM_FAIL_START', '1', true);
    try {
        for (const [browser, reason] of [[{executable: '/fixture/chromium'}, 'start-failed'], [null, 'not-found']]) {
            const child = launcher.spawnv(['gjs', '-m', `${root.get_path()}/magic-pointer-chromium.js`,
                'http://127.0.0.1', '--window-size=640,845', JSON.stringify(browser)]);
            const [, output, errors] = child.communicate_utf8(null, null);
            assert(child.get_successful() && JSON.parse(output).reason === reason, `Chromium helper uses Shell's choice: ${errors}`);
        }
    } finally {
        launcher.close();
    }
    print('Chromium helper: explicit browser and missing browser PASS');
}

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
    const shortcut = (name, appId) => appId ? `${applications}/${appId}.AndromedaGlint.${name}.desktop`
        : `${applications}/org.gnome.Andromeda.MagicPointer.${name}.desktop`;
    const appIds = [undefined, ...FLATPAK_BROWSERS.map(([id]) => id)];
    const extensionPath = root.get_path();
    const ensure = browser => ensureDesktopEntry(extensionPath, browser, null);
    const exec = 'xdg-open https://gemini.google.com/app';
    const wmClass = 'brave-gemini.google.com__app-Default';
    const readEntry = (name, appId) => {
        const entry = new GLib.KeyFile();
        entry.load_from_file(shortcut(name, appId), GLib.KeyFileFlags.KEEP_TRANSLATIONS);
        return key => entry.get_string('Desktop Entry', key);
    };
    const assertActive = activeId => {
        for (const appId of appIds)
            for (const {name} of WEB_ASSISTANTS)
                assert(GLib.file_test(shortcut(name, appId), GLib.FileTest.EXISTS) === (appId === activeId),
                    `Only the selected browser's shortcut set should exist: ${shortcut(name, appId)}`);
    };
    try {
        GLib.setenv('XDG_DATA_HOME', dataDir, true);
        assert(GLib.get_user_data_dir() === dataDir, 'Desktop entries use the scratch data directory');
        GLib.mkdir_with_parents(cache, 0o700);
        GLib.mkdir_with_parents(applications, 0o700);
        GLib.file_set_contents(`${cache}/gemini.svg`, svg);
        GLib.file_set_contents(shortcut('Gemini'), '[Desktop Entry]\nType=Application\nName=Gemini\n' +
            `Icon=${cache}/gemini.svg\nExec=${exec}\nStartupWMClass=${wmClass}\nName[fr]=Gemini épinglé\n`);
        await ensure(null);
        assert(readEntry('Web')('Name') === 'Glint' && readEntry('Web')('Icon') === `${extensionPath}/icons/magic-pointer.svg`,
            'WebKit keeps the Glint name and icon');
        assert(readEntry('Local')('Name') === 'Glint' && readEntry('Local')('Icon') === `${extensionPath}/icons/assistants/local.svg`,
            'Local keeps the Glint name and uses the green chip');
        assert(readEntry('Gemini')('Icon') === `${extensionPath}/icons/assistants/gemini.svg`,
            'WebKit refreshes an existing pinned shortcut to the bundled Gemini logo');
        assert(!GLib.file_test(shortcut('Claude'), GLib.FileTest.EXISTS), 'WebKit leaves missing shortcuts absent');

        GLib.file_set_contents(`${cache}/gemini.png`, png);
        await ensure(null);
        const pinned = readEntry('Gemini');
        assert(pinned('Icon') === `${cache}/gemini.png`, 'a missing Chromium browser still refreshes the shortcut to PNG');
        assert(pinned('Exec') === exec && pinned('StartupWMClass') === wmClass && pinned('Name[fr]') === 'Gemini épinglé',
            'the icon refresh preserves the other pinned shortcut fields');
        assert(!GLib.file_test(shortcut('Claude'), GLib.FileTest.EXISTS), 'missing Chromium leaves missing shortcuts absent');

        let browser = {executable: '/usr/bin/brave-browser'};
        await ensure(browser);
        assert(readEntry('Claude')('StartupWMClass') === 'brave-claude.ai__new-Default', 'Chromium creates missing shortcuts');
        assertActive(undefined);
        print('Chromium site icons: bounded PNG and embedded ICO PNG, SVG rejection and pinned shortcut refresh PASS');
        for (const [appId, brand] of [
            ['com.google.Chrome', 'chrome'],
            ['org.chromium.Chromium', 'chrome'],
            ['com.brave.Browser', 'brave'],
            ['com.microsoft.Edge', 'msedge'],
            ['com.vivaldi.Vivaldi', 'vivaldi'],
            ['io.github.ungoogled_software.ungoogled_chromium', 'chrome'],
        ]) {
            browser = {executable: `/var/lib/flatpak/exports/bin/${appId}`, flatpak: appId};
            await ensure(browser);
            assertActive(appId);
            assert(readEntry('Claude', appId)('StartupWMClass') === `${brand}-claude.ai__new-Default`, `WM class for ${appId}`);
            assert(readEntry('Gemini', appId)('Icon') === `${cache}/gemini.png`, `PNG icon for ${appId}`);
        }
        GLib.unlink(`${cache}/gemini.png`);
        await ensure(null);
        assert(readEntry('Gemini', browser.flatpak)('Icon') === `${extensionPath}/icons/assistants/gemini.svg`,
            'WebKit refreshes a retained Flatpak shortcut to the bundled Gemini logo');
        browser = {executable: '/usr/bin/brave-origin-stable'};
        const entries = await ensure(browser);
        assertActive(undefined);
        await checkRegistration(entries, applications, browser);
        assert(GLib.file_test(shortcut('Web'), GLib.FileTest.EXISTS), 'Switching browser families preserves the WebKit entry');
        print('Chromium desktop entries: native IDs, all Flatpak IDs, icon refresh and stale set removal PASS');
    } finally {
        removeTempTree(Gio.File.new_for_path(dataDir));
    }
}

{
    const source = read('magic-pointer-chromium.js');
    const helpers = source.slice(source.indexOf('function appLaunchCommand('), source.indexOf('function run('));
    const appLaunchCommand = new Function(`${helpers}\nreturn appLaunchCommand;`)();
    const appId = 'org.chromium.Chromium';
    const launcher = `/var/lib/flatpak/exports/bin/${appId}`;
    const flags = ['--user-data-dir=/scratch path', '--test-type', '--ozone-platform=wayland'];
    const url = 'http://127.0.0.1/fixture';
    const size = {width: 601, height: 799};
    const argumentsFor = executable => [executable, ...flags, '--window-size=640,845'];
    const tail = [...flags, '--window-size=601,799', `--app=${url}`];
    assert(JSON.stringify(appLaunchCommand(argumentsFor(launcher), appId, 12345, url, size)) ===
        JSON.stringify(['flatpak', 'run', '--parent-pid=12345', '--parent-share-pids', appId, ...tail]),
    'Flatpak relaunch joins the ready host PID namespace and keeps the browser arguments');
    const native = '/usr/bin/chromium';
    assert(JSON.stringify(appLaunchCommand(argumentsFor(native), undefined, 12345, url, size)) ===
        JSON.stringify([native, ...tail]), 'Native relaunch uses its original executable and arguments');
    print('Chromium app relaunch: native argv and Flatpak host PID namespace PASS');

    const profile = GLib.dir_make_tmp('mp-chromium-drops-XXXXXX');
    const selection = `${profile}/selection with spaces.PNG`;
    const dropRoot = `${profile}/glint-drops`;
    const pid = new Gio.Credentials().get_unix_pid();
    const dropDirectory = `${dropRoot}/${pid}`;
    const removeTree = file => {
        const flags = Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS;
        if (file.query_file_type(flags, null) === Gio.FileType.DIRECTORY) {
            const entries = file.enumerate_children('standard::name', flags, null);
            try {
                for (let entry = entries.next_file(null); entry; entry = entries.next_file(null))
                    removeTree(entries.get_child(entry));
            } finally {
                entries.close(null);
            }
        }
        file.delete(null);
    };
    let helper, stop, exited;
    try {
        const lines = [], calls = [], events = [];
        const records = new Map();
        let quit;
        exited = new Promise(resolve => (quit = resolve));
        const fixture = new Function('Gio', 'GLib', 'dropDirectory', 'records', 'print', 'cdp', 'loop', 'calls',
            `${helpers}
            const copyFile = copyDrop;
            copyDrop = async (...args) => {
                calls.push('copy-started');
                const file = await copyFile(...args);
                calls.push('copy-finished');
                return file;
            };
            const TEST = false, RETRY_DELAY = 0, initialUrl = 'http://127.0.0.1';
            const dropCopies = new Set(), keptDrops = new Map(), launches = new Set(), pendingHandOffs = new Set();
            const waiters = new Set(), commands = new Map(), targets = new Map(), providerTargets = new Set();
            const cancellable = new Gio.Cancellable();
            const pipeInput = {close_async() {}}, pipeOutput = pipeInput, writes = Promise.resolve();
            const evaluate = async (_record, expression) => {
                if (expression.includes('.dropPoint()')) {
                    calls.push('dropPoint');
                    return {x: 10, y: 20};
                }
                if (expression.includes('.canRetry(')) {
                    calls.push('canRetry');
                    return true;
                }
                return null;
            };
            const handoffFailureReason = reason => reason;
            const hostOf = url => url, findTarget = async () => ({targetId: 'replacement', title: 'Replacement'});
            const stopIcon = () => {}, finishClose = () => {}, startIcon = () => {}, updateTitlePoll = () => {}, poll = () => {};
            let stopped = false, closing = false, sawProviderPage = false, opening = 0;
            let pollSource = 0, titlePollSource = 0, closingSource = 0;
            ${source.slice(source.indexOf('    function stop('), source.indexOf('    function finishClose('))}
            ${source.slice(source.indexOf('    function clearPending('), source.indexOf('    async function poll('))}
            ${source.slice(source.indexOf('    async function handOff('), source.indexOf('    function read()'))}
            return {onStage, stop, handOff, copyDrop, removeDrops, removeStaleDrops};`)(
            Gio, GLib, dropDirectory, records, line => lines.push(JSON.parse(line)), async (method, params) => {
                if (method === 'Target.attachToTarget')
                    return {sessionId: 'replacement-session'};
                if (method === 'Input.dispatchDragEvent') {
                    calls.push(params.type);
                    events.push(params);
                }
                return null;
            }, {quit}, calls);
        const {onStage, handOff, copyDrop, removeDrops, removeStaleDrops} = fixture;
        stop = fixture.stop;

        GLib.file_set_contents(selection, 'selection bytes');
        const linkTarget = `${profile}/link-target/${pid}`;
        GLib.mkdir_with_parents(linkTarget, 0o700);
        const protectedFile = `${linkTarget}/original`;
        GLib.file_set_contents(protectedFile, 'keep');
        for (const [link, target] of [[dropRoot, GLib.path_get_dirname(linkTarget)], [dropDirectory, linkTarget]]) {
            Gio.File.new_for_path(link).make_symbolic_link(target, null);
            removeStaleDrops(dropRoot);
            removeDrops(dropDirectory);
            const [copy] = await Promise.allSettled([copyDrop(dropDirectory, selection, null)]);
            assert(copy.status === 'rejected' && GLib.file_test(link, GLib.FileTest.IS_SYMLINK) &&
                GLib.file_test(protectedFile, GLib.FileTest.IS_REGULAR), 'Drop staging and cleanup leave directory links alone');
            GLib.unlink(link);
            GLib.mkdir_with_parents(dropRoot, 0o700);
        }

        const helperScript = `${profile}/magic-pointer-chromium.js`;
        GLib.file_set_contents(helperScript, "import GLib from 'gi://GLib';\nprint('ready');\nnew GLib.MainLoop(null, false).run();\n");
        helper = Gio.Subprocess.new(['gjs', '-m', helperScript], Gio.SubprocessFlags.STDOUT_PIPE);
        const input = new Gio.DataInputStream({base_stream: helper.get_stdout_pipe()});
        try {
            assert(input.read_line_utf8(null)[0] === 'ready', 'Scratch GJS helper is running');
        } finally {
            input.close(null);
        }
        const liveDirectory = `${dropRoot}/${helper.get_identifier()}`;
        const liveFile = `${liveDirectory}/copy.PNG`;
        GLib.mkdir_with_parents(liveDirectory, 0o700);
        GLib.file_set_contents(liveFile, 'live copy');
        GLib.mkdir_with_parents(dropDirectory, 0o700);
        const staleFile = `${dropDirectory}/stale.PNG`;
        const staleLink = `${dropDirectory}/file-link`;
        GLib.file_set_contents(staleFile, 'stale copy');
        Gio.File.new_for_path(staleLink).make_symbolic_link(protectedFile, null);
        removeStaleDrops(dropRoot);
        assert(GLib.file_test(liveFile, GLib.FileTest.IS_REGULAR) && !GLib.file_test(staleFile, GLib.FileTest.EXISTS),
            'Startup keeps the running Glint helper and reaps copies for an unrelated GJS process');
        assert(GLib.file_test(staleLink, GLib.FileTest.IS_SYMLINK) && GLib.file_test(protectedFile, GLib.FileTest.IS_REGULAR),
            'Cleanup only unlinks regular files');
        GLib.unlink(staleLink);

        const record = {provider: 'gemini', targetId: 'original'};
        const other = {provider: 'claude'};
        records.set(record.provider, record);
        records.set(other.provider, other);
        const request = id => ({id, generation: 1, paths: [selection], drops: new Map(),
            escaped: new Set(), deadline: GLib.get_monotonic_time() + 10000000, resolveDone() {}});
        const stage = (current, name, retry = 0) => {
            const pending = current.pending;
            return onStage(current, pending,
                {id: pending.id, generation: pending.generation, stage: name, index: 0, dropSerial: 1, retry});
        };
        const paste = async (current, retry = 0) => {
            await stage(current, 'paste', retry);
            const file = current.pending.drops.get(0);
            assert(events.at(-1).data.files[0] === file, 'Trusted drop uses the staged path');
            assert(file.startsWith(`${dropDirectory}/`) && /^[0-9a-f-]{36}\.PNG$/.test(GLib.path_get_basename(file)),
                'Staging uses a random name with the original extension');
            assert(new TextDecoder().decode(GLib.file_get_contents(file)[1]) === 'selection bytes', 'Staging copies the file bytes');
            return file;
        };
        record.pending = request(1);
        calls.length = 0;
        const sentFile = await paste(record);
        assert(calls.join() === 'copy-started,copy-finished,dropPoint,dragEnter,dragOver,drop',
            'The copy completes before the drop point is measured and the drag starts');
        const info = Gio.File.new_for_path(dropDirectory).query_info('unix::mode', Gio.FileQueryInfoFlags.NONE, null);
        assert((info.get_attribute_uint32('unix::mode') & 0o777) === 0o700, 'Drop directory must be private');
        calls.length = 0;
        assert(await paste(record, 1) === sentFile, 'Repeated drops reuse the request copy');
        assert(calls.join() === 'canRetry,dropPoint,dragEnter,canRetry,dragOver,canRetry,drop',
            'The retry checks eligibility before measuring the drop point');
        await stage(record, 'sent');
        records.delete(record.provider);
        await handOff({provider: record.provider, url: 'http://127.0.0.1',
            request: {...request(2), signIn: true, paths: []}});
        const replacement = records.get(record.provider);
        assert(replacement.targetId === 'replacement' && GLib.file_test(sentFile, GLib.FileTest.IS_REGULAR),
            'Opening a replacement window preserves the provider\'s staged file');
        await handOff({provider: record.provider, url: 'http://127.0.0.1',
            request: {...request(3), openOnly: true, text: '', paths: []}});
        assert(lines.at(-1).stage === 'opened' && !replacement.pending && GLib.file_test(sentFile, GLib.FileTest.IS_REGULAR),
            'A private Ask instead opens the provider without starting a composer handoff');

        other.pending = request(3);
        const failedFile = await paste(other);
        assert(failedFile !== sentFile, 'An independent request gets a distinct file');
        await stage(other, 'attachment-failed');
        assert(GLib.file_test(failedFile, GLib.FileTest.IS_REGULAR), 'Failure keeps the staged file until the next hand-off');
        assert(lines.at(-1).stage === 'failed' && lines.at(-1).image === selection, 'Failure reports the original attachment path');

        await handOff({provider: record.provider, url: 'http://127.0.0.1', request: request(4)});
        assert(!GLib.file_test(sentFile, GLib.FileTest.EXISTS) &&
            GLib.file_test(failedFile, GLib.FileTest.IS_REGULAR), 'The next hand-off clears just that provider\'s kept copies');
        const exitingFile = await paste(replacement);
        other.pending = request(5);
        calls.length = 0;
        const pendingCopy = stage(other, 'paste');
        assert(calls.join() === 'copy-started', 'The next copy is in flight when the helper stops');
        stop();
        await exited;
        await Promise.allSettled([pendingCopy]);
        assert(!calls.includes('dropPoint'), 'A request superseded during the copy never measures a drop point');
        assert(![failedFile, exitingFile].some(file => GLib.file_test(file, GLib.FileTest.EXISTS)) &&
            !GLib.file_test(dropDirectory, GLib.FileTest.EXISTS),
            'Helper exit removes its kept, existing and in-flight copies and its directory');
        assert(GLib.file_test(liveFile, GLib.FileTest.IS_REGULAR), 'Helper exit leaves the other helper\'s copies alone');
        helper.force_exit();
        helper.wait(null);
        helper = null;
        removeStaleDrops(dropRoot);
        assert(!GLib.file_test(liveDirectory, GLib.FileTest.EXISTS), 'Startup removes the folder for a dead helper');
        assert(GLib.file_test(selection, GLib.FileTest.IS_REGULAR), 'Cleanup preserves the clipboard fallback source');
        print('Chromium Flatpak attachments: private staging, symlink guards, helper liveness, provider retention, fresh drop points and exit cleanup PASS');
    } finally {
        if (stop) {
            stop();
            await exited;
        }
        if (helper) {
            if (helper.get_identifier() !== null)
                helper.force_exit();
            helper.wait(null);
        }
        removeTree(Gio.File.new_for_path(profile));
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
    const chrome = `/app/chromium/chrome\0${argument}\0`;
    const decoys = [
        {pid: 10, cmdline: `/usr/bin/bwrap\0${chrome}`, status: 'NSpid:\t10\n'},
        {pid: 11, cmdline: `/usr/bin/bwrap\0${chrome}`, status: 'NSpid:\t11\t2\n'},
        {pid: 12, cmdline: `${chrome}--type=renderer\0`, status: 'NSpid:\t12\t2\n'},
        {pid: 13, cmdline: chrome, status: 'NSpid:\t2\n'},
        {pid: 14, cmdline: `/app/chromium/chrome\0${argument}-other\0`, status: 'NSpid:\t14\t2\n'},
        {pid: 15, cmdline: chrome, status: 'NSpid:\t15\t2\t3\n'},
        {pid: 16, cmdline: `/app/chromium/chrome ${argument} --type=renderer\0`, status: 'NSpid:\t16\t2\n'},
    ];
    assert(hostPidFor(2, profile, decoys) === null, 'wrapper, child, native, other profile and ancestor namespace do not match');
    const browser = {pid: 17, cmdline: chrome, status: 'Name:\tchrome\nNSpid:\t17\t5\t2\nState:\tS\n'};
    assert(hostPidFor(2, profile, [...decoys, browser]) === 17, 'host pid comes from the browser with the matching innermost pid');
    print('Flatpak Chromium host PID: wrappers, renderer children, profiles and nested PID namespaces PASS');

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

    const nativeOrphan = spawn(profile);
    const flatpakOrphan = spawn(profile);
    const browserPid = Number(flatpakOrphan.get_identifier());
    setLock(nativeOrphan);
    const entries = [...chromiumProcessEntries(profile)];
    const orphanEntry = entries.find(({pid}) => pid === browserPid);
    assert(orphanEntry && entries.some(({pid}) => pid === Number(nativeOrphan.get_identifier())),
        'the /proc reader must find both scratch processes');
    assert(!clearChromiumOrphan(profile, reportedSignal, {flatpak: true, entries}),
        'without a namespace match the scan must ignore a matching native lock');
    orphanEntry.status = `NSpid:\t${browserPid}\t2\n`;
    assert(clearChromiumOrphan(profile, (pid, signal) => {
        assert(pid === browserPid, 'only the namespaced orphan should receive a signal');
        reportedSignal(pid, signal);
    }, {flatpak: true, entries}), 'the Flatpak orphan scan finds and clears the browser using its host pid');
    flatpakOrphan.wait(null);
    assert(flatpakOrphan.get_if_signaled() && flatpakOrphan.get_term_sig() === 15 && nativeOrphan.get_identifier() !== null,
        'the namespaced orphan gets TERM and the native process survives');
    print('Flatpak Chromium orphan: /proc scan ignores SingletonLock and signals only the namespaced browser PASS');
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
const windowSource = read('features/assistantWindows.js').replace(/^import .*;\n/gm, '').replace(/^export /gm, '');
const source = `${windowSource}
${overlaySource.slice(overlaySource.indexOf('export class ')).replace('export ', '')}
    return {AssistantWindows, MagicPointerOverlay, closeHelperStreams};`;
const warnings = [];
const notices = [];
const removedSelections = [];
const url = 'http://127.0.0.1';
const launchContext = {};
const browserLaunches = [];
const gio = {icon_new_for_string: Gio.icon_new_for_string, AppInfo: {
    launch_default_for_uri_async(uri, context) { browserLaunches.push({uri, context}); },
}};
const privateCopies = [], failedQuestions = [];
const st = {Clipboard: {get_default: () => ({set_text() {}})}, ClipboardType: {CLIPBOARD: 0}};
const installSignals = new Map();
const appSystem = {
    connectObject(name, callback, owner) {
        assert(name === 'installed-changed', 'the launcher watches for app installs');
        installSignals.set(owner, callback);
    },
    disconnectObject(owner) { installSignals.delete(owner); },
};
const shell = {
    display: {disconnect() {}},
    window_manager: {disconnect() {}},
    get_current_time: () => 42,
    create_app_launch_context(time, workspace) {
        assert(time === 42 && workspace === -1, 'browser fallback uses the Shell time and default workspace');
        return launchContext;
    },
};
const {AssistantWindows, MagicPointerOverlay, closeHelperStreams} = new Function('GLib', 'ASSISTANTS', 'WEB_ASSISTANTS', 'LOCAL_IMAGE_LIMIT', 'isUserSession', 'removeSelections',
    'selectionFile', 'handoffFailureReason', 'console', 'Gio', 'St', 'Shell', 'Main', 'global',
    'registerGlassProvider', 'unregisterGlassProvider', 'copyPrivateText', 'MessageTray', source)(
    GLib, ASSISTANTS, WEB_ASSISTANTS, LOCAL_IMAGE_LIMIT, () => true,
    images => removedSelections.push(...images), path => {
        if (path === 'invalid.png')
            throw new Error('Invalid selection path');
    }, reason => reason,
    {warn: message => warnings.push(message)}, gio, st, {AppSystem: {get_default: () => appSystem}},
    {layoutManager: {currentMonitor: {index: 0}}, messageTray: {add() {}},
        notify() {}, notifyError(_title, message) { notices.push(message); }}, shell,
    () => ({update: null}), () => {}, text => privateCopies.push(text),
    {Source: class {
        constructor(options) { Object.assign(this, options); }
        connectObject(_name, run) { this.gone = run; }
        destroy() { this.gone(); }
        addNotification(item) { failedQuestions.push(item); }
    },
        Notification: class { constructor(options) { Object.assign(this, options); } addAction(label, run) { Object.assign(this, {label, run}); }}});

for (const flatpak of [false, true]) {
    const overlay = new AssistantWindows({}, {});
    overlay._stopWebPlacement = () => {};
    const actions = [];
    const stream = name => ({close_async() { actions.push(name); }});
    const helper = {engine: 'chromium', flatpak, requests: new Map(), retries: [], cancellable: new Gio.Cancellable(),
        process: {force_exit() { actions.push('kill'); }},
        input: stream('stdout'), output: stream('stdin')};
    overlay._helpers.set('chromium', helper);
    overlay._stopWebHelper(helper);
    if (flatpak) {
        assert(actions.join() === 'stdin', 'Stopping Flatpak Chromium sends EOF and keeps stdout open during cleanup');
        helper.exited = true;
        closeHelperStreams(helper);
        assert(actions.join() === 'stdin,stdout', 'Flatpak stdout closes after the helper exits');
    } else {
        assert(actions.join() === 'kill,stdout,stdin', 'Native Chromium keeps its immediate shutdown path');
    }
}
print('Chromium teardown: stdin EOF for Flatpak drop cleanup and native immediate shutdown PASS');

for (const engine of ['local', 'chromium']) {
    const overlay = new AssistantWindows({}, {});
    const helper = engine => ({engine, requests: new Map(), retries: [], cancellable: new Gio.Cancellable(), exited: true});
    const local = helper('local'), web = helper('chromium');
    overlay._helpers.set('local', local).set('chromium', web);
    const watch = helper => ({helper, selected: {}, candidates: new Map(), laters: new Set()});
    const localWatch = watch(local);
    const webWatch = watch(web);
    let disconnected = false;
    const window = {disconnect() { disconnected = true; }};
    overlay._webPlacements = new Map([['local', localWatch], ['chatgpt', webWatch]]);
    overlay._chromiumWindows = new Map([['gemini', {window, signal: 1, helper: web}]]);
    overlay._webReservations = new Set([localWatch.selected, webWatch.selected, window]);
    overlay._stopWebHelper(engine === 'local' ? local : web);
    const localRemains = engine !== 'local';
    assert(overlay._webReservations.has(localWatch.selected) === localRemains &&
        overlay._webPlacements.has('local') === localRemains, 'The local watch keeps its reservation until its own helper stops');
    assert(overlay._webReservations.has(webWatch.selected) === !localRemains &&
        overlay._webPlacements.has('chatgpt') === !localRemains &&
        overlay._webReservations.has(window) === !localRemains &&
        overlay._chromiumWindows.has('gemini') === !localRemains && disconnected === localRemains,
    'Both the in-flight web watch and the placed Chromium window keep their reservations until their helper stops');
}
print('Glint placement reservations: stopping either helper preserves the other helper’s windows PASS');

function fixture(webkitReady = true) {
    const overlay = new AssistantWindows({path: root.get_path()}, {get_string: () => 'auto', get_boolean: () => false},
        {prepare() {}});
    const spawns = [];
    const writes = [];
    let response;
    overlay._webWindowRect = () => ({x: 100, y: 100, width: 640, height: 845});
    overlay._readClipboardText = () => Promise.resolve(null);
    overlay._watchWebWindow = () => {};
    overlay._startWebHelper = engine => {
        spawns.push(engine);
        let receive, line;
        const helper = {engine, requests: new Map(), retries: [], cancellable: new Gio.Cancellable(), process: {force_exit() {}},
            output: {write_all_async(bytes, _priority, _cancel, callback) {
                    writes.push({engine, message: JSON.parse(new TextDecoder().decode(bytes))});
                    callback(this, {});
                },
                write_all_finish() {}, close_async() {}}};
        overlay._helpers.set(engine, helper);
        if (engine === 'chromium' && response === 'timeout') {
            helper.ready = Promise.resolve(false);
        } else {
            helper.input = {
                read_line_async(_priority, _cancel, callback) {
                    receive = () => callback(this, {});
                },
                read_line_finish_utf8: () => [line],
                close_async() {},
            };
            helper.report = message => {
                line = message === null ? null : JSON.stringify(message);
                receive();
            };
            helper.ready = new Promise(resolve => {
                helper.resolveReady = ready => {
                    helper.resolveReady = null;
                    resolve(ready);
                };
            });
            overlay._readWebHelper(helper);
            helper.report(engine === 'webkit' ? {webkit: webkitReady} : response);
        }
        return helper;
    };
    return {overlay, writes, run(message) { response = message; }, async send(message, request = {provider: 'gemini', text: 'fixture', url, images: []}) {
        for (const helper of overlay._helpers.values())
            overlay._stopWebHelper(helper);
        response = message;
        const before = spawns.length;
        await overlay.launch(request);
        return spawns.slice(before).join();
    }};
}

const absent = fixture();
assert(await absent.send({engine: null, reason: 'not-found'}) === 'chromium,webkit', 'not-found falls back');
assert(absent.overlay._chromiumUnavailable && await absent.send('timeout') === 'webkit', 'not-found persists for the session');
installSignals.get(absent.overlay)();
assert(!installSignals.has(absent.overlay) && await absent.send({engine: 'chromium', pid: 123}) === 'chromium',
    'an app install disconnects the watcher and allows Chromium to be tried again');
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

const local = fixture();
local.overlay._readClipboardText = () => { throw new Error('A local request does not need the clipboard'); };
const localRequest = {provider: 'local', text: 'Local question', images: []};
assert(await local.send({engine: 'local'}, localRequest) === 'local' && local.overlay._helpers.get('local').available,
    'Local engine has its own readiness and bypasses clipboard access');
assert(await local.send({engine: null}, localRequest) === 'local' &&
    browserLaunches.length === 1 && notices.at(-1) === "Couldn't open the local model window",
'Failure in the local engine never starts a web engine or default browser');
{
    const overlay = new MagicPointerOverlay({path: root.get_path()}, {});
    overlay._launchWeb = async () => {};
    overlay._signInSetup(WEB_ASSISTANTS[0]);
    const notice = failedQuestions.at(-1);
    assert(notice.title === 'Finish setting up Glint' && notice.source.title === 'Glint' &&
        notice.source.icon.get_file().equal(root.resolve_relative_path('icons/magic-pointer-cursor-symbolic.svg')),
    'the sign-in reminder uses the same Glint cursor glyph');
    overlay._setupSource.destroy();
}
const alternative = {stage: 'ask-instead', id: 7, handoff: 1, provider: 'chatgpt', text: 'Try ChatGPT', images: ['fixture.png'], private: true};
for (const outcome of ['fallback', 'accepted', 'failed', 'cancelled', 'disposed', 'eof', 'stopped',
    'invalid path', 'invalid message', 'placement error']) {
    const {overlay, writes, send, run} = fixture(outcome !== 'fallback');
    await send({engine: 'local'}, localRequest);
    const protocol = overlay._helpers.get('local');
    overlay._readClipboardText = () => { throw new Error('A private handoff must bypass the clipboard'); };
    run(failed);
    removedSelections.length = 0;
    const message = outcome === 'invalid path' ? {...alternative, images: ['invalid.png']}
        : outcome === 'invalid message' ? {...alternative, provider: 'unknown'} : alternative;
    if (outcome === 'placement error')
        overlay._webWindowRect = () => { throw new Error('Placement failed'); };
    protocol.report(message);
    if (outcome === 'disposed')
        overlay._disposed = true;
    await overlay._webLaunch;
    const routed = writes.find(({engine}) => engine === 'webkit')?.message;
    if (['fallback', 'accepted', 'failed', 'cancelled', 'eof', 'stopped'].includes(outcome)) {
        assert(routed?.provider === 'chatgpt' && routed.url === WEB_ASSISTANTS[1].webUrl &&
            routed.images.join() === alternative.images.join() && routed.text === alternative.text && routed._omitClipboard,
        'Ask instead sends the question and images to the web helper');
    } else {
        assert(!routed, `The Shell does not start a browser after ${outcome}`);
    }
    const replies = () => writes.filter(({message}) => ['web-started', 'web-failed'].includes(message.stage)).map(({message}) => message);
    assert(overlay._helpers.get('local') === protocol && !protocol.stopped && replies().every(message => message.stage !== 'web-started'),
        'The local answer stays open until browser acceptance');
    const web = overlay._helpers.get('webkit');
    if (outcome === 'accepted') {
        assert(!removedSelections.length, 'The browser can still read the PNG');
        web.report({stage: 'accepted', handoff: routed.handoff});
        web.report({stage: 'sent', handoff: routed.handoff});
    } else if (outcome === 'failed' || outcome === 'cancelled') {
        web.report({stage: outcome, handoff: routed.handoff, reason: 'attachment'});
    } else if (outcome === 'eof') {
        web.report(null);
    } else if (outcome === 'stopped') {
        overlay._stopWebHelper(web);
    }
    await overlay._webLaunch;
    const reply = replies();
    assert(reply.length === 1 && reply[0].id === alternative.id && reply[0].handoff === alternative.handoff &&
        reply[0].stage === (outcome === 'accepted' ? 'web-started' : 'web-failed'),
    `The Shell acknowledges ${outcome} exactly once with the matching id`);
    assert(removedSelections.includes(message.images[0]), `The Shell releases the PNG after ${outcome}`);
}
{
    const {overlay, writes, send, run} = fixture();
    await send({engine: 'local'}, localRequest);
    run({engine: 'chromium', pid: 123});
    overlay._helpers.get('local').report(alternative);
    await overlay._webLaunch;
    const browser = overlay._helpers.get('chromium');
    const {handoff} = writes.find(({engine}) => engine === 'chromium').message;
    browser.report({stage: 'failed', handoff, reason: 'browser-closed'});
    run(failed);
    browser.report(null);
    await overlay._webLaunch;
    assert(overlay._helpers.has('webkit') && !writes.some(({message}) => message.stage === 'web-failed'),
        'An automatic retry keeps the local hand-off pending');
    overlay._helpers.get('webkit').report({stage: 'accepted', handoff});
    await overlay._webLaunch;
    assert(writes.some(({message}) => message.stage === 'web-started' && message.id === alternative.id),
        'A retry acknowledges the original local request on acceptance');
    overlay._helpers.get('webkit').report({stage: 'sent', handoff});
}
{
    const {overlay, send} = fixture();
    await send({engine: 'local'}, localRequest);
    const protocol = overlay._helpers.get('local');
    overlay._stopWebHelper(protocol);
    removedSelections.length = 0;
    protocol.report(alternative);
    assert(removedSelections.includes(alternative.images[0]) && !overlay._helpers.has('chromium') && !overlay._helpers.has('webkit'),
        'Paths buffered at local shutdown are removed without starting a browser');
}
print('Glint local helper: readiness, Ask instead acknowledgment, fallback and PNG cleanup PASS');

const localSource = read('local-answer/view.js');
const extract = name => localSource.slice(localSource.indexOf(`    ${name}(`),
    localSource.indexOf('\n    }', localSource.indexOf(`    ${name}(`)) + 6);
let closed = false;
const asked = [];
const turn = {question: 'The local answer', askInstead: {sensitive: true}};
const otherTurn = {question: 'Another question', askInstead: {sensitive: true}};
const view = new Function(`return {
${extract('_setWebHandoff')},
${extract('_askInstead')},
${extract('handle')}};`)();
Object.assign(view, {_active: true, _handoff: 1, _imageTurn: null, _turns: [turn, otherTurn], _webHandoff: null, _webId: 0,
    _stage: (stage, fields) => asked.push({stage, ...fields}), _onWebStarted: () => closed = true});
const askInstead = (provider, item) => view._askInstead(provider, item);
const handOff = message => view.handle({handoff: 1, ...message});
askInstead('chatgpt', turn);
askInstead('gemini', otherTurn);
assert(asked.length === 1 && asked[0].stage === 'ask-instead' && !closed &&
    !turn.askInstead.sensitive && !otherTurn.askInstead.sensitive, 'Only one Ask instead hand-off is sent while the menus are insensitive');
handOff({stage: 'web-failed', id: asked[0].id + 1});
assert(!closed && !turn.askInstead.sensitive, 'The local process ignores a failure for a different hand-off');
handOff({stage: 'web-failed', id: asked[0].id});
assert(!closed && turn.askInstead.sensitive && otherTurn.askInstead.sensitive, 'A matching failure re-enables each menu');
askInstead('gemini', otherTurn);
assert(asked.length === 2 && asked[1].id !== asked[0].id, 'A new choice gets its own id');
handOff({stage: 'web-started', id: asked[0].id});
assert(!closed && !otherTurn.askInstead.sensitive, 'The local process ignores acceptance of an earlier hand-off');
handOff({stage: 'web-started', id: asked[1].id});
assert(closed, 'The local process closes on acknowledgment of its request');
print('Glint local window: single hand-off, failure recovery and matching web-started acknowledgment PASS');

{
    const prompts = [];
    const credits = [];
    const model = {id: 'fixture-model', title: 'Fixture model'};
    const image = new GLib.Bytes(new Uint8Array([1]));
    const prompt = 'Use the Glint prompt';
    class Widget {
        constructor(properties) { Object.assign(this, properties); }
        append() {}
        add_css_class() {}
    }
    const answer = new Function('Gio', 'Gtk', 'GLib', 'clear', 'label', 'checkLocalModels', 'GLINT_PROMPT', 'pickModel',
        'ask', 'renderLocalText', 'credit', 'PROBING', `return {
            ${extract('_finishTurn')},
            ${localSource.slice(localSource.indexOf('    async _run('), localSource.indexOf('    _askQuestion(')).trim()}
        };`)(
        Gio, {Box: Widget, Spinner: Widget, Align: {}}, {
            timeout_add: () => 1,
            source_remove() {},
        }, () => {}, text => ({label: text}), async () => ({server: {loopback: true}, models: [model]}),
        prompt, (models, options) => {
            assert(options.name === model.id, 'The local answer model comes from Glint settings');
            return models[0];
        }, async ({messages, selectModel, onDelta}) => {
            prompts.push(messages);
            selectModel({vision: true});
            onDelta('Fixture ');
            return 'Fixture answer';
        }, (reply, text) => { reply.text = text; }, (_icon, text) => credits.push(text), false);
    const turn = {question: 'What did I select?', images: [image], reply: new Widget()};
    const followUp = {question: 'Tell me more', reply: new Widget()};
    Object.assign(answer, {_turns: [turn], _imageTurn: turn, _changed() {}, _appendActions() {},
        _settings: {get_string: () => model.id}});
    await answer._run(turn);
    answer._turns.push(followUp);
    await answer._run(followUp);
    assert(prompts[0][0].content === prompt && prompts[1][1].images[0] === image &&
        prompts[1][2].content === 'Fixture answer' && prompts[1][3].content === followUp.question,
    'A Glint follow-up keeps the original selection, answer and prompt');
    assert(followUp.reply.text === 'Fixture answer' && credits.at(-1) === 'Fixture model · on this computer',
        'The plain answer renders the completed text and model credit');
}
print('Glint local answer: prompt, image follow-up and model credit PASS');
