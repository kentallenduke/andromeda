#!/usr/bin/gjs -m
// An installed browser owns the pages; DevTools polling covers hand-offs and initial window titles.
import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';

import {WEB_ASSISTANTS} from './lib/assistants.js';
import {findChromiumBrowser} from './lib/chromiumBrowser.js';
import {chromiumProcessEntries, clearChromiumOrphan, hostPidFor} from './lib/chromiumOrphan.js';
import {handoffFailureReason, handoffScript} from './lib/handoffScript.js';
import {canOpenPopupExternally, popupStaysInApp} from './lib/webPopupRules.js';

const TEST = GLib.getenv('ANDROMEDA_MAGIC_POINTER_WEB_TEST') === 'local-fixtures';
const RETRY_DELAY = TEST ? Number(GLib.getenv('ANDROMEDA_MAGIC_POINTER_CHROMIUM_RETRY_DELAY_MS')) : 0;
const PROVIDERS = Object.fromEntries(WEB_ASSISTANTS.map(provider => [provider.id, provider.webUrl]));
const scriptPath = Gio.File.new_for_uri(import.meta.url).get_path();
const ICON_LIMIT = 1024 * 1024;
const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

function rankedIcons(links) {
    return links.filter(link => {
        try {
            return GLib.Uri.parse(link.url, GLib.UriFlags.NONE).get_scheme() === 'https' &&
                !/dark/i.test(link.media) && !/image\/svg\+xml/i.test(link.type) &&
                !/\.svg(?:[?#]|$)/i.test(link.url);
        } catch {
            return false;
        }
    }).map(link => {
        const ico = /image\/(?:x-icon|vnd\.microsoft\.icon|ico)/i.test(link.type) || /\.ico(?:[?#]|$)/i.test(link.url);
        const png = /image\/png/i.test(link.type) || /\.png(?:[?#]|$)/i.test(link.url);
        const sizes = [...link.sizes.matchAll(/(?:^|\s)(\d+)x(\d+)(?=\s|$)/gi)]
            .map(match => Math.min(Number(match[1]), Number(match[2]), 512));
        const size = Math.max(0, ...sizes, ico && /\bany\b/i.test(link.sizes) ? 48 : 0);
        return {...link, size, rank: (png || ico) && size >= 48 ? 0 : 1};
    }).sort((a, b) => a.rank - b.rank || b.size - a.size);
}

function siteIconPng(data) {
    if (!data.length || data.length > ICON_LIMIT)
        return null;
    const isPng = bytes => bytes.length >= PNG_SIGNATURE.length &&
        PNG_SIGNATURE.every((byte, index) => bytes[index] === byte);
    if (isPng(data))
        return data;
    if (data.length >= 6 && data[0] === 0 && data[1] === 0 && data[2] === 1 && data[3] === 0) {
        const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
        const count = view.getUint16(4, true);
        const directoryEnd = 6 + count * 16;
        if (!count || directoryEnd > data.length)
            return null;
        let largest = null, area = 0;
        for (let i = 0; i < count; i++) {
            const entry = 6 + i * 16;
            const width = data[entry] || 256, height = data[entry + 1] || 256;
            const size = view.getUint32(entry + 8, true);
            const offset = view.getUint32(entry + 12, true);
            if (offset < directoryEnd || offset > data.length || size > data.length - offset)
                continue;
            const png = data.subarray(offset, offset + size);
            if (isPng(png) && width * height > area) {
                largest = png;
                area = width * height;
            }
        }
        return largest;
    }
    return null;
}

function requestUrl(request) {
    if (!TEST)
        return request.url === PROVIDERS[request.provider] ? request.url : null;
    try {
        const uri = GLib.Uri.parse(request.url, GLib.UriFlags.NONE);
        return uri.get_scheme() === 'http' && uri.get_host() === '127.0.0.1' ? request.url : null;
    } catch {
        return null;
    }
}

function hostOf(url) {
    try {
        return GLib.Uri.parse(url, GLib.UriFlags.NONE).get_host();
    } catch {
        return null;
    }
}

// GLib's raw pipe fd array isn't an out parameter in GI. A short launcher mode
// transfers Gio's anonymous stdin/stdout pipes to the browser, then closes its copies.
function browserLauncher() {
    const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.STDOUT_SILENCE});
    const descriptors = new Gio.UnixFDList();
    descriptors.append(0);
    descriptors.append(1);
    const [readFd, writeFd] = descriptors.steal_fds();
    let process;
    try {
        launcher.take_fd(readFd, 3);
        launcher.take_fd(writeFd, 4);
        process = launcher.spawnv(ARGV.slice(1));
    } finally {
        launcher.close();
        GLib.close(0);
        GLib.close(1);
    }
    const loop = new GLib.MainLoop(null, false);
    process.wait_async(null, (source, result) => {
        source.wait_finish(result);
        loop.quit();
    });
    loop.run();
}

function limitFlatpakScope(pid) {
    try {
        const [, bytes] = GLib.file_get_contents(`/proc/${pid}/cgroup`);
        const scope = new TextDecoder().decode(bytes).match(/\/(app-flatpak-[^/\n]+\.scope)$/m)?.[1];
        if (scope)
            Gio.Subprocess.new(['systemctl', '--user', 'set-property', '--runtime', scope,
                'MemoryHigh=3G', 'MemoryMax=4G', 'MemorySwapMax=1G'],
                Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_SILENCE);
    } catch {
        // The browser can exit before the scope is found, and systemd is optional.
    }
}

function appLaunchCommand(command, flatpak, pid, url, size) {
    const args = command.slice(1).filter(arg => !arg.startsWith('--window-size='));
    const launcher = flatpak ? ['flatpak', 'run', `--parent-pid=${pid}`, '--parent-share-pids', flatpak] : [command[0]];
    return [...launcher, ...args, `--window-size=${size.width},${size.height}`, `--app=${url}`];
}

function isDropDirectory(directory) {
    return !GLib.file_test(directory, GLib.FileTest.IS_SYMLINK) && GLib.file_test(directory, GLib.FileTest.IS_DIR);
}

function isHelperDropDirectory(directory) {
    return isDropDirectory(GLib.path_get_dirname(directory)) && isDropDirectory(directory);
}

function removeDrop(path) {
    if (isHelperDropDirectory(GLib.path_get_dirname(path)) &&
        !GLib.file_test(path, GLib.FileTest.IS_SYMLINK) && GLib.file_test(path, GLib.FileTest.IS_REGULAR))
        GLib.unlink(path);
}

function removeDrops(directory) {
    if (!isHelperDropDirectory(directory))
        return;
    let entries;
    try {
        entries = GLib.Dir.open(directory, 0);
    } catch {
        return;
    }
    let name;
    while ((name = entries.read_name()) !== null)
        removeDrop(`${directory}/${name}`);
    entries.close();
    if (isHelperDropDirectory(directory))
        GLib.rmdir(directory);
}

function dropHelperIsRunning(pid) {
    try {
        const [, bytes] = GLib.file_get_contents(`/proc/${pid}/cmdline`);
        const [command, ...args] = new TextDecoder().decode(bytes).split('\0');
        return GLib.path_get_basename(command) === 'gjs' &&
            args.some(arg => GLib.path_get_basename(arg) === 'magic-pointer-chromium.js');
    } catch (error) {
        // An unreadable command line may still belong to a live helper.
        return !error.matches(GLib.FileError, GLib.FileError.NOENT);
    }
}

function removeStaleDrops(root) {
    if (!isDropDirectory(root))
        return;
    let entries;
    try {
        entries = GLib.Dir.open(root, 0);
    } catch {
        return;
    }
    let name;
    while ((name = entries.read_name()) !== null)
        if (/^[1-9]\d*$/.test(name) && !dropHelperIsRunning(name))
            removeDrops(`${root}/${name}`);
    entries.close();
}

function ensureDropDirectory(directory) {
    if (GLib.file_test(directory, GLib.FileTest.IS_SYMLINK) ||
        GLib.mkdir_with_parents(directory, 0o700) !== 0 || !isDropDirectory(directory) ||
        GLib.chmod(directory, 0o700) !== 0)
        throw new Error('Could not create the browser drop directory');
}

async function copyDrop(directory, path, cancellable) {
    ensureDropDirectory(GLib.path_get_dirname(directory));
    ensureDropDirectory(directory);
    const name = GLib.path_get_basename(path);
    const dot = name.lastIndexOf('.');
    const extension = dot > 0 ? name.slice(dot) : '';
    const copy = `${directory}/${GLib.uuid_string_random()}${extension}`;
    const source = Gio.File.new_for_path(path);
    const target = Gio.File.new_for_path(copy);
    try {
        await new Promise((resolve, reject) => source.copy_async(target, Gio.FileCopyFlags.NONE,
            GLib.PRIORITY_DEFAULT, cancellable, null, (file, result) => {
                try {
                    resolve(file.copy_finish(result));
                } catch (error) {
                    reject(error);
                }
            }));
        return copy;
    } catch (error) {
        removeDrop(copy);
        throw error;
    }
}

function run(browser) {
    const loop = new GLib.MainLoop(null, false);
    const cancellable = new Gio.Cancellable();
    const input = new Gio.DataInputStream({base_stream: new GioUnix.InputStream({fd: 0, close_fd: false})});
    const profile = `${GLib.get_user_data_dir()}/andromeda/web-chromium/${GLib.path_get_basename(browser.executable)}`;
    if (GLib.mkdir_with_parents(profile, 0o700) !== 0 || GLib.chmod(profile, 0o700) !== 0)
        throw new Error('Could not create the browser profile');
    const initialUrl = ARGV[0] ?? PROVIDERS.gemini;
    if (!Object.entries(PROVIDERS).some(([provider]) => requestUrl({provider, url: initialUrl})))
        throw new Error('Invalid initial provider URL');
    const windowSize = (ARGV[1] ?? '--window-size=640,845').match(/^--window-size=([1-9]\d*),([1-9]\d*)$/);
    if (!windowSize)
        throw new Error('Invalid browser window size');
    const firstUrl = (TEST && GLib.getenv('ANDROMEDA_MAGIC_POINTER_CHROMIUM_FIRST_URL')) || initialUrl;
    if (TEST && !requestUrl({provider: 'gemini', url: firstUrl}))
        throw new Error('Invalid first page URL');
    const command = [browser.executable, `--user-data-dir=${profile}`,
        '--disable-blink-features=AutomationControlled', '--test-type', '--no-first-run', '--no-default-browser-check',
        `--window-size=${windowSize[1]},${windowSize[2]}`];
    if (GLib.getenv('ANDROMEDA_MAGIC_POINTER_CHROMIUM_HEADLESS') === '1')
        command.push('--headless=new');
    else if (TEST && GLib.getenv('WAYLAND_DISPLAY'))
        command.push('--ozone-platform=wayland');
    const dropRoot = browser.flatpak ? `${profile}/glint-drops` : null;
    const dropDirectory = dropRoot ? `${dropRoot}/${new Gio.Credentials().get_unix_pid()}` : null;
    if (dropRoot)
        removeStaleDrops(dropRoot);
    const process = Gio.Subprocess.new(['gjs', '-m', scriptPath, '--browser', ...command,
        '--remote-debugging-pipe', `--app=${firstUrl}`],
    Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE);
    const pipeInput = process.get_stdout_pipe();
    const pipeOutput = process.get_stdin_pipe();
    const commands = new Map();
    const targets = new Map();
    const externalTargets = new Set();
    const records = new Map();
    const providerTargets = new Set();
    const waiters = new Set();
    const launches = new Set();
    const startupTitles = new Set();
    const pendingHandOffs = new Set();
    const dropCopies = new Set();
    const keptDrops = new Map();
    let serial = 0, requestSerial = 0, pollSource = 0, titlePollSource = 0, closingSource = 0;
    let titlePolling = false;
    let stopped = false, closing = false, ready = false, opening = 0, sawProviderPage = false;
    let pipeAnswered = false, orphanProfile = null, pid;
    let buffer = new Uint8Array(0);
    let writes = Promise.resolve(), requests = Promise.resolve();
    const decoder = new TextDecoder();

    function stop(browserClosed = false) {
        if (stopped)
            return;
        stopped = true;
        // A no-pipe --app relaunch can become the browser if the main one dies.
        // End tracked launchers before reporting failures that start a new helper.
        for (const launch of launches)
            if (launch.get_identifier() !== null)
                launch.force_exit();
        if (browserClosed && !ready && !pipeAnswered)
            orphanProfile = profile;
        // Include requests still queued behind findTarget, in arrival order.
        if (browserClosed && !closing)
            for (const {provider, request} of pendingHandOffs)
                if (!request.delivered)
                    print(JSON.stringify({id: request.id, handoff: request.handoff,
                        stage: 'failed', provider, reason: 'browser-closed',
                        image: request.paths[0] ?? null}));
        pendingHandOffs.clear();
        cancellable.cancel();
        if (pollSource)
            GLib.source_remove(pollSource);
        if (titlePollSource)
            GLib.source_remove(titlePollSource);
        if (closingSource)
            GLib.source_remove(closingSource);
        pollSource = titlePollSource = closingSource = 0;
        for (const record of records.values()) {
            stopIcon(record);
            if (record.pending?.delivered)
                fail(record, record.pending, 'page-changed');
            else
                clearPending(record);
        }
        for (const waiter of [...waiters])
            waiter.finish(null);
        for (const pending of commands.values()) {
            GLib.source_remove(pending.timeout);
            pending.reject(new Error('Browser disconnected'));
        }
        commands.clear();
        // Closing both ends also ends the browser if the helper is killed.
        pipeInput.close_async(GLib.PRIORITY_DEFAULT, null, finishClose);
        writes.finally(() => pipeOutput.close_async(GLib.PRIORITY_DEFAULT, null, finishClose));
        if (dropDirectory) {
            // A cancelled copy can still be unwinding on a Gio worker.
            Promise.allSettled(dropCopies).then(() => {
                removeDrops(dropDirectory);
                loop.quit();
            });
        } else {
            loop.quit();
        }
    }

    function finishClose(stream, result) {
        try {
            stream.close_finish(result);
        } catch {
            // EOF and cancellation may already have closed the stream.
        }
    }

    function cdp(method, params = {}, sessionId = null) {
        if (stopped)
            return Promise.reject(new Error('Browser disconnected'));
        const id = ++serial;
        const message = {id, method, params, ...(sessionId ? {sessionId} : {})};
        const promise = new Promise((resolve, reject) => {
            const timeout = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 10, () => {
                commands.delete(id);
                reject(new Error(`${method} timed out`));
                return GLib.SOURCE_REMOVE;
            });
            commands.set(id, {resolve, reject, timeout});
        });
        writes = writes.then(() => new Promise((resolve, reject) => {
            pipeOutput.write_all_async(new TextEncoder().encode(`${JSON.stringify(message)}\0`),
                GLib.PRIORITY_DEFAULT, cancellable, (stream, result) => {
                    try {
                        stream.write_all_finish(result);
                        resolve();
                    } catch (error) {
                        reject(error);
                    }
                });
        })).catch(() => stop(true));
        return promise;
    }

    function closeBrowser() {
        if (closing || stopped)
            return;
        closing = true;
        updateTitlePoll();
        cdp('Browser.close').catch(() => {}).finally(stop);
        closingSource = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 2, () => {
            closingSource = 0;
            stop();
            return GLib.SOURCE_REMOVE;
        });
    }

    function readPipe() {
        pipeInput.read_bytes_async(65536, GLib.PRIORITY_DEFAULT, cancellable, (stream, result) => {
            try {
                const bytes = stream.read_bytes_finish(result);
                if (!bytes.get_size()) {
                    stop(true);
                    return;
                }
                const data = bytes.get_data();
                const chunk = new Uint8Array(buffer.length + data.length);
                chunk.set(buffer);
                chunk.set(data, buffer.length);
                let start = 0, end;
                while ((end = chunk.indexOf(0, start)) !== -1) {
                    const message = JSON.parse(decoder.decode(chunk.subarray(start, end)));
                    start = end + 1;
                    if (message.id) {
                        pipeAnswered = true;
                        const pending = commands.get(message.id);
                        if (pending) {
                            commands.delete(message.id);
                            GLib.source_remove(pending.timeout);
                            if (message.error)
                                pending.reject(new Error(message.error.message));
                            else
                                pending.resolve(message.result);
                        }
                    } else {
                        onEvent(message);
                    }
                }
                buffer = chunk.slice(start);
                if (!stopped)
                    readPipe();
            } catch (error) {
                if (!stopped)
                    console.warn(`Glint Chromium pipe: ${error.message}`);
                stop(true);
            }
        });
    }

    function updateTarget(info) {
        targets.set(info.targetId, info);
        if (info.type !== 'page')
            return;
        const record = [...records.values()].find(r => r.targetId === info.targetId);
        const title = info.title ?? '';
        if (record && !record.titles.has(title)) {
            record.titles.add(title);
            print(JSON.stringify({stage: 'title', provider: record.provider, title}));
        }
        if (isProviderPage(info)) {
            providerTargets.add(info.targetId);
            sawProviderPage = true;
        }
    }

    function reportStartupTitles() {
        for (const info of targets.values()) {
            if (!isStartupPage(info))
                continue;
            const title = info.title ?? '';
            if (!startupTitles.has(title)) {
                startupTitles.add(title);
                print(JSON.stringify({stage: 'startup', title}));
            }
        }
    }

    function needsTitlePoll() {
        return !stopped && !closing && (waiters.size > 0 ||
            [...records.values()].some(record => record.titleDeadline > GLib.get_monotonic_time()));
    }

    async function pollTitles() {
        if (titlePolling)
            return;
        titlePolling = true;
        try {
            const {targetInfos} = await cdp('Target.getTargets');
            if (!needsTitlePoll())
                return;
            for (const info of targetInfos) {
                // Don't revive a target destroyed while getTargets was in flight.
                if (targets.has(info.targetId))
                    updateTarget(info);
            }
            reportStartupTitles();
            for (const waiter of [...waiters])
                waiter.update();
        } catch (error) {
            if (!stopped && !closing)
                console.warn(`Glint Chromium titles: ${error.message}`);
        } finally {
            titlePolling = false;
        }
    }

    function updateTitlePoll() {
        if (!needsTitlePoll()) {
            if (titlePollSource)
                GLib.source_remove(titlePollSource);
            titlePollSource = 0;
        } else if (!titlePollSource) {
            titlePollSource = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 500, () => {
                if (!needsTitlePoll()) {
                    titlePollSource = 0;
                    return GLib.SOURCE_REMOVE;
                }
                pollTitles();
                return GLib.SOURCE_CONTINUE;
            });
        }
    }

    function onEvent(message) {
        const info = message.params?.targetInfo;
        if (message.method === 'Target.targetCreated' || message.method === 'Target.targetInfoChanged') {
            updateTarget(info);
            if (info.type !== 'page')
                return;
            if (info.openerId) {
                let opener = targets.get(info.openerId);
                const visited = new Set();
                while (opener && !visited.has(opener.targetId)) {
                    visited.add(opener.targetId);
                    const record = [...records.values()].find(r => r.targetId === opener.targetId);
                    if (record) {
                        if (!popupStaysInApp(info.url, record.host) && !externalTargets.has(info.targetId)) {
                            externalTargets.add(info.targetId);
                            cdp('Target.closeTarget', {targetId: info.targetId}).catch(() => {});
                            if (!TEST && canOpenPopupExternally(info.url)) {
                                Gio.AppInfo.launch_default_for_uri_async(info.url, null, cancellable, (_source, result) => {
                                    try {
                                        Gio.AppInfo.launch_default_for_uri_finish(result);
                                    } catch (error) {
                                        if (!stopped)
                                            console.warn(`Glint link: ${error.message}`);
                                    }
                                });
                            }
                        }
                        break;
                    }
                    opener = targets.get(opener.openerId);
                }
            }
            for (const waiter of [...waiters])
                waiter.update();
        } else if (message.method === 'Target.targetDestroyed') {
            const id = message.params.targetId;
            targets.delete(id);
            externalTargets.delete(id);
            providerTargets.delete(id);
            for (const [provider, record] of records) {
                if (record.targetId !== id)
                    continue;
                stopIcon(record);
                if (record.pending)
                    fail(record, record.pending, 'page-changed');
                records.delete(provider);
            }
            updateTitlePoll();
            for (const waiter of [...waiters])
                waiter.update();
            if (sawProviderPage && !providerTargets.size && !opening)
                closeBrowser();
        }
    }

    function isProviderPage(info) {
        if (info.type !== 'page' || info.openerId)
            return false;
        // The startup fixture shares the provider's loopback host, but not its path.
        if (TEST && firstUrl !== initialUrl && hostOf(info.url) === hostOf(firstUrl)) {
            try {
                if (GLib.Uri.parse(info.url, GLib.UriFlags.NONE).get_path() ===
                    GLib.Uri.parse(firstUrl, GLib.UriFlags.NONE).get_path())
                    return false;
            } catch {
                return false;
            }
        }
        return [initialUrl, ...Object.values(PROVIDERS)].some(url => hostOf(url) === hostOf(info.url));
    }

    function availableTarget(info, host) {
        return isProviderPage(info) && hostOf(info.url) === host &&
            ![...records.values()].some(record => record.targetId === info.targetId);
    }

    function isStartupPage(info) {
        // A provider keeps its target through sign-in redirects to another host.
        return info.type === 'page' && !info.openerId && !isProviderPage(info) &&
            ![...records.values()].some(record => record.targetId === info.targetId);
    }

    function launchApp(url, size) {
        // A running browser ignores --window-size on a forwarded launch; it applies when this starts it.
        const launch = Gio.Subprocess.new(appLaunchCommand(command, browser.flatpak, pid, url, size),
            Gio.SubprocessFlags.STDOUT_SILENCE);
        launches.add(launch);
        launch.wait_async(null, (source, result) => {
            source.wait_finish(result);
            launches.delete(launch);
        });
    }

    function findTarget(provider, url, deadline, relaunch, size) {
        const host = hostOf(url);
        const found = [...targets.values()].find(info => availableTarget(info, host));
        if (found)
            return Promise.resolve(found);
        return new Promise((resolve, reject) => {
            const waiter = {timeout: 0, relaunch: 0, deadline: 0, sawStartup: false, relaunched: false,
                creating: false, targetId: null};
            waiter.finish = (info, error = null) => {
                if (!waiters.delete(waiter))
                    return;
                updateTitlePoll();
                for (const source of [waiter.timeout, waiter.relaunch, waiter.deadline])
                    if (source)
                        GLib.source_remove(source);
                if (error)
                    reject(error);
                else
                    resolve(info);
            };
            const armTimeout = (fallback = false) => {
                if (waiter.timeout)
                    GLib.source_remove(waiter.timeout);
                waiter.timeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, fallback ? 5000 : 10000, () => {
                    waiter.timeout = 0;
                    if (fallback)
                        createWindow();
                    else
                        waiter.finish(null);
                    return GLib.SOURCE_REMOVE;
                });
            };
            const createWindow = async () => {
                waiter.creating = true;
                try {
                    if (TEST)
                        print(JSON.stringify({stage: 'fallback-window', provider}));
                    const {targetId} = await cdp('Target.createTarget', {url, newWindow: true});
                    if (!waiters.has(waiter))
                        return;
                    waiter.creating = false;
                    waiter.targetId = targetId;
                    armTimeout();
                    waiter.update();
                } catch (error) {
                    waiter.finish(null, error);
                }
            };
            const launch = () => {
                launchApp(url, size);
                armTimeout(true);
            };
            waiter.update = () => {
                // Discovery events can arrive before createTarget returns its target id.
                if (waiter.creating)
                    return;
                const target = [...targets.values()].find(info => availableTarget(info, host) &&
                    (!waiter.targetId || info.targetId === waiter.targetId));
                if (target) {
                    waiter.finish(target);
                } else if (waiter.targetId) {
                    return;
                } else if ([...targets.values()].some(isStartupPage)) {
                    waiter.sawStartup = true;
                    reportStartupTitles();
                    if (waiter.timeout)
                        GLib.source_remove(waiter.timeout);
                    if (waiter.relaunch)
                        GLib.source_remove(waiter.relaunch);
                    waiter.timeout = waiter.relaunch = 0;
                } else if (waiter.sawStartup && !waiter.relaunched && !waiter.relaunch) {
                    waiter.relaunch = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 3000, () => {
                        waiter.relaunch = 0;
                        waiter.relaunched = true;
                        try {
                            launch();
                        } catch (error) {
                            waiter.finish(null, error);
                        }
                        return GLib.SOURCE_REMOVE;
                    });
                }
            };
            waiter.deadline = GLib.timeout_add(GLib.PRIORITY_DEFAULT,
                Math.max(1, Math.ceil((deadline - GLib.get_monotonic_time()) / 1000)), () => {
                    waiter.deadline = 0;
                    waiter.finish(null, new Error('sign-in-timeout'));
                    return GLib.SOURCE_REMOVE;
                });
            waiters.add(waiter);
            updateTitlePoll();
            try {
                if (relaunch)
                    launch();
                else
                    armTimeout();
                waiter.update();
            } catch (error) {
                waiter.finish(null, error);
            }
        });
    }

    async function evaluate(record, expression) {
        const result = await cdp('Runtime.evaluate', {expression, returnByValue: true}, record.sessionId);
        if (result.exceptionDetails)
            throw new Error(result.exceptionDetails.text ?? 'Page script failed');
        return result.result.value;
    }

    function iconActive(record) {
        return !stopped && !closing && records.get(record.provider) === record && targets.has(record.targetId);
    }

    function stopIcon(record) {
        const capture = record.iconCapture;
        if (!capture)
            return;
        capture.cancellable.cancel();
        if (capture.retrySource)
            GLib.source_remove(capture.retrySource);
        capture.retrySource = 0;
        capture.resume?.();
        capture.resume = null;
    }

    async function captureIcon(record, url) {
        if (!iconActive(record) || TEST && GLib.Uri.parse(url, GLib.UriFlags.NONE).get_scheme() !== 'https')
            return;
        const capture = {cancellable: new Gio.Cancellable(), retrySource: 0, resume: null};
        record.iconCapture = capture;
        const check = () => {
            if (!iconActive(record) || capture.cancellable.is_cancelled())
                throw new Error('Icon capture stopped');
        };
        const command = async (method, params) => {
            check();
            const result = await cdp(method, params, record.sessionId);
            check();
            return result;
        };
        const io = (object, method, finish, ...args) => {
            check();
            return new Promise((resolve, reject) => object[method](...args, capture.cancellable, (source, result) => {
                try {
                    resolve(source[finish](result));
                } catch (error) {
                    reject(error);
                }
            }));
        };
        const deadline = GLib.get_monotonic_time() + 10 * 1000000;
        let candidates;
        do {
            check();
            let page;
            try {
                page = await evaluate(record, `({href: location.href,
                    icons: Array.from(document.querySelectorAll('link[rel~="icon"]'), link =>
                        ({url: link.href, sizes: link.sizes.value, type: link.type, media: link.media}))})`);
            } catch {
                // The first hand-off can navigate while evaluation is in flight.
            }
            check();
            candidates = page && hostOf(page.href) === record.host ? rankedIcons(page.icons) : [];
            if (candidates.length)
                break;
            if (GLib.get_monotonic_time() >= deadline)
                return;
            await new Promise(resolve => {
                capture.resume = resolve;
                capture.retrySource = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 500, () => {
                    capture.retrySource = 0;
                    capture.resume = null;
                    resolve();
                    return GLib.SOURCE_REMOVE;
                });
            });
        } while (GLib.get_monotonic_time() < deadline);
        if (!candidates.length)
            return;
        const {frameTree} = await command('Page.getFrameTree');
        for (const candidate of candidates) {
            let handle;
            const chunks = [];
            let length = 0;
            try {
                const {resource} = await command('Network.loadNetworkResource', {frameId: frameTree.frame.id,
                    url: candidate.url, options: {disableCache: false, includeCredentials: false}});
                handle = resource.stream;
                if (!resource.success || !handle)
                    throw new Error('Could not load site icon');
                while (true) {
                    const chunk = await command('IO.read', {handle, size: Math.min(65536, ICON_LIMIT + 1 - length)});
                    const bytes = chunk.base64Encoded ? GLib.base64_decode(chunk.data) : new TextEncoder().encode(chunk.data);
                    length += bytes.length;
                    if (length > ICON_LIMIT)
                        throw new Error('Site icon exceeds 1 MiB');
                    chunks.push(bytes);
                    if (chunk.eof)
                        break;
                    if (!bytes.length)
                        throw new Error('Empty site icon stream');
                }
            } finally {
                if (handle && iconActive(record))
                    await command('IO.close', {handle});
            }
            const data = new Uint8Array(length);
            let offset = 0;
            for (const chunk of chunks) {
                data.set(chunk, offset);
                offset += chunk.length;
            }
            const icon = siteIconPng(data);
            if (!icon)
                continue;
            check();
            const root = `${GLib.get_user_data_dir()}/andromeda`;
            const path = `${root}/assistant-icons`;
            if (GLib.mkdir_with_parents(path, 0o700) !== 0 ||
                GLib.chmod(root, 0o700) !== 0 || GLib.chmod(path, 0o700) !== 0)
                throw new Error('Could not create the site icon directory');
            const directory = Gio.File.new_for_path(path);
            const file = directory.get_child(`${record.provider}.png`);
            const contents = new GLib.Bytes(icon);
            let current;
            try {
                [current] = await io(file, 'load_bytes_async', 'load_bytes_finish');
            } catch (error) {
                if (!error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
                    throw error;
            }
            let changed = !current?.equal(contents);
            if (changed)
                await io(file, 'replace_contents_bytes_async', 'replace_contents_finish', contents,
                    null, false, Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION);
            check();
            if (GLib.chmod(file.get_path(), 0o600) !== 0)
                throw new Error('Could not secure the site icon');
            try {
                await io(directory.get_child(`${record.provider}.svg`),
                    'delete_async', 'delete_finish', GLib.PRIORITY_LOW);
                changed = true;
            } catch (error) {
                if (!error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
                    throw error;
            }
            check();
            if (changed)
                print(JSON.stringify({stage: 'icon', provider: record.provider}));
            return;
        }
    }

    function startIcon(record, url) {
        // Icon work is never part of the hand-off promise, including synchronous failures.
        Promise.resolve().then(() => captureIcon(record, url)).catch(error => {
            if (iconActive(record))
                console.warn(`Glint site icon: ${error.message}`);
        });
    }

    function clearPending(record) {
        const request = record.pending;
        record.pending = null;
        // The page can still read a dropped file after send, so copies last until the next hand-off.
        if (request?.drops.size)
            keptDrops.set(record.provider, [...request.drops.values()]);
        request?.resolveDone();
        if (request?.timeout)
            GLib.source_remove(request.timeout);
        if (request?.dropTimeout)
            GLib.source_remove(request.dropTimeout);
        request?.dropWait?.();
        if (![...records.values()].some(r => r.pending) && pollSource) {
            GLib.source_remove(pollSource);
            pollSource = 0;
        }
    }

    function fail(record, request, reason) {
        if (record.pending !== request)
            return;
        reason = handoffFailureReason(reason);
        print(JSON.stringify({id: request.id, handoff: request.handoff, provider: record.provider, stage: 'failed', reason,
            image: request.paths[request.failedIndex ?? 0] ?? null}));
        evaluate(record, 'if (window.__andromedaHandoff) window.__andromedaHandoff.cancelled = true;').catch(() => {});
        clearPending(record);
    }

    function pauseDrop(request, milliseconds) {
        return new Promise(resolve => {
            request.dropWait = resolve;
            request.dropTimeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, milliseconds, () => {
                request.dropTimeout = 0;
                request.dropWait = null;
                resolve();
                return GLib.SOURCE_REMOVE;
            });
        });
    }

    async function stageDrop(record, request, index, path) {
        if (request.drops.has(index))
            return request.drops.get(index);
        const copying = copyDrop(dropDirectory, path, cancellable).then(copy => {
            if (record.pending !== request) {
                removeDrop(copy);
                return null;
            }
            request.drops.set(index, copy);
            return copy;
        });
        dropCopies.add(copying);
        try {
            return await copying;
        } catch {
            throw new Error('attachment');
        } finally {
            dropCopies.delete(copying);
        }
    }

    async function onStage(record, request, message) {
        if (record.pending !== request || message.id !== request.id || message.generation !== request.generation)
            return;
        if (message.stage === 'sent')
            clearPending(record);
        if (TEST && message.stage !== 'failed' || message.stage === 'sent')
            print(JSON.stringify({...message, handoff: request.handoff}));
        if (message.stage === 'composer') {
            request.composerFound = true;
        } else if (message.stage === 'paste') {
            if (!Number.isInteger(message.index) || message.index < 0 || message.index >= request.paths.length ||
                !Number.isInteger(message.dropSerial) || message.dropSerial < 1)
                throw new Error('invalid-drop');
            const path = request.paths[message.index];
            request.failedIndex = message.index;
            if (message.retry && Number.isFinite(RETRY_DELAY) && RETRY_DELAY > 0)
                await pauseDrop(request, RETRY_DELAY);
            if (record.pending !== request)
                return;
            if (!path)
                throw new Error('invalid-drop');
            const file = dropDirectory ? await stageDrop(record, request, message.index, path) : path;
            if (record.pending !== request)
                return;
            const canRetry = () => evaluate(record, `(() => {
                const token = window.__andromedaHandoff;
                return token?.id === ${request.id} && token.generation === ${request.generation} &&
                    token.canRetry(${message.index}, ${message.dropSerial});
            })()`);
            const dropPoint = async () => {
                if ((message.retry && !await canRetry()) || record.pending !== request)
                    return null;
                return await evaluate(record, `window.__andromedaHandoff?.id === ${request.id} &&
                    window.__andromedaHandoff.generation === ${request.generation}
                    ? window.__andromedaHandoff.dropPoint() : null`) ?? {x: message.x, y: message.y};
            };
            let point = await dropPoint();
            if (!point || record.pending !== request)
                return;
            if (point.covered && !request.escaped.has(message.index)) {
                request.escaped.add(message.index);
                for (const type of ['keyDown', 'keyUp']) {
                    if (record.pending !== request)
                        return;
                    await cdp('Input.dispatchKeyEvent', {type, key: 'Escape', code: 'Escape',
                        windowsVirtualKeyCode: 27}, record.sessionId);
                }
                if (record.pending !== request)
                    return;
                const deadline = GLib.get_monotonic_time() + 1000000;
                do {
                    await pauseDrop(request, 100);
                    if (record.pending !== request)
                        return;
                    point = await dropPoint();
                    if (!point || record.pending !== request)
                        return;
                } while (point.covered && GLib.get_monotonic_time() < deadline);
            }
            if (!Number.isFinite(point.x) || !Number.isFinite(point.y))
                throw new Error('invalid-drop');
            const data = {items: [], files: [file], dragOperationsMask: 1};
            let dropped = false;
            for (const type of ['dragEnter', 'dragOver', 'drop']) {
                if (type !== 'dragEnter' && message.retry && !await canRetry())
                    return;
                if (record.pending !== request)
                    return;
                try {
                    await cdp('Input.dispatchDragEvent', {type, x: point.x, y: point.y, data}, record.sessionId);
                    dropped = type === 'drop';
                } catch {
                    // Let the page controller try its synthetic-drop fallback.
                    break;
                }
            }
            if (record.pending === request)
                await evaluate(record, `(() => {
                    const token = window.__andromedaHandoff;
                    if (token?.id === ${request.id} && token.generation === ${request.generation} &&
                        !token.cancelled && token.index === ${message.index} && token.dropSerial === ${message.dropSerial})
                        token.${dropped ? 'dropped' : 'dropFailed'} = ${message.dropSerial};
                })()`);
        } else if (message.stage === 'send' && message.attached === request.paths.length && !request.sendRequested) {
            request.sendRequested = true;
            const queue = await evaluate(record, `(() => {
                if (window.__andromedaHandoff?.id === ${request.id} && window.__andromedaHandoff.generation === ${request.generation})
                    window.__andromedaHandoff.send();
                return (window.__andromedaHandoffQueue ?? []).splice(0);
            })()`);
            // Read the synchronous sent report before a submit can replace the document.
            for (const report of queue ?? [])
                await onStage(record, request, report);
        } else if (message.stage === 'failed' || message.stage === 'attachment-failed') {
            request.failedIndex = message.index ?? request.failedIndex;
            fail(record, request, message.reason ?? (message.stage === 'attachment-failed' ? 'attachment' : 'error'));
        }
    }

    async function poll(record, request) {
        if (request.polling)
            return;
        request.polling = true;
        try {
            const state = await evaluate(record, `({href: location.href, readyState: document.readyState,
                token: window.__andromedaHandoff ? {id: window.__andromedaHandoff.id,
                    generation: window.__andromedaHandoff.generation} : null,
                queue: (window.__andromedaHandoffQueue ?? []).splice(0)})`);
            if (record.pending !== request)
                return;
            if (state.token?.id !== request.id || state.token?.generation !== request.generation) {
                if (state.readyState !== 'complete' || hostOf(state.href) !== record.host || request.sendRequested)
                    return;
                if (request.composerFound) {
                    fail(record, request, 'page-changed');
                    return;
                }
                request.generation++;
                await evaluate(record, handoffScript({id: request.id, generation: request.generation,
                    text: request.text, images: request.images}, 'queue'));
            } else {
                for (const message of state.queue)
                    await onStage(record, request, message);
            }
        } catch (error) {
            fail(record, request, error.message);
        } finally {
            request.polling = false;
        }
    }

    async function handOff(entry) {
        if (stopped || closing)
            return;
        const {provider, url, request} = entry;
        const openOnly = request.openOnly || request.signIn;
        let record = records.get(provider);
        opening++;
        try {
            if (record?.pending && !openOnly) {
                // A queued send to the same page must not cancel the previous PNG.
                await record.pending.done;
                if (stopped || closing)
                    return;
                record = records.get(provider);
            }
            request.images = request.paths.map(path => {
                const [ok, bytes] = GLib.file_get_contents(path);
                if (!ok)
                    throw new Error('Could not read selection');
                return GLib.base64_encode(bytes);
            });
            if (!record) {
                const host = hostOf(url);
                const firstPage = request.id === 1 && host === hostOf(initialUrl);
                const target = await findTarget(provider, url, request.deadline, !firstPage, request.size);
                if (!target)
                    throw new Error('no-page');
                const {sessionId} = await cdp('Target.attachToTarget', {targetId: target.targetId, flatten: true});
                const title = targets.get(target.targetId)?.title ?? target.title ?? '';
                record = {provider, host, targetId: target.targetId, sessionId, pending: null,
                    titles: new Set([title]), titleDeadline: GLib.get_monotonic_time() + 30 * 1000000};
                records.set(provider, record);
                print(JSON.stringify({stage: 'page', handoff: request.handoff, provider, title}));
                startIcon(record, url);
                updateTitlePoll();
            }
            if (openOnly) {
                request.delivered = true;
                print(JSON.stringify({stage: 'opened', handoff: request.handoff, provider}));
                request.resolveDone();
                return;
            }
            for (const copy of keptDrops.get(provider) ?? [])
                removeDrop(copy);
            keptDrops.delete(provider);
            record.pending = request;
            request.timeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT,
                Math.max(1, Math.ceil((request.deadline - GLib.get_monotonic_time()) / 1000)), () => {
                    request.timeout = 0;
                    fail(record, request, 'sign-in-timeout');
                    return GLib.SOURCE_REMOVE;
                });
            await cdp('Page.navigate', {url}, record.sessionId);
            request.delivered = true;
            if (record.pending !== request || stopped)
                return;
            request.pollReady = true;
            print(JSON.stringify({stage: 'accepted', handoff: request.handoff, provider}));
            if (TEST)
                print(JSON.stringify({id: request.id, handoff: request.handoff,
                    stage: 'request', provider: record.provider, target: record.targetId}));
            // Different providers can be handed off while an earlier one is signing
            // in. Keep each request alive, sharing one source for their page polls.
            if (!pollSource) {
                pollSource = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 200, () => {
                    for (const pendingRecord of records.values())
                        if (pendingRecord.pending?.pollReady)
                            poll(pendingRecord, pendingRecord.pending);
                    return GLib.SOURCE_CONTINUE;
                });
            }
        } catch (error) {
            if (record?.pending === request) {
                fail(record, request, error.message);
            } else if (!stopped) {
                print(JSON.stringify({id: request.id, handoff: request.handoff, provider, stage: 'failed',
                    reason: handoffFailureReason(error.message), image: request.paths[0] ?? null}));
            }
        } finally {
            pendingHandOffs.delete(entry);
            opening--;
            if (sawProviderPage && !providerTargets.size && !opening)
                closeBrowser();
        }
    }

    function read() {
        input.read_line_async(GLib.PRIORITY_DEFAULT, cancellable, (stream, result) => {
            try {
                const [line] = stream.read_line_finish_utf8(result);
                if (line === null) {
                    closeBrowser();
                    return;
                }
                const message = JSON.parse(line);
                const url = requestUrl(message);
                const openOnly = message.signIn === true || message.openOnly === true;
                if (PROVIDERS[message.provider] && (openOnly ||
                    typeof message.text === 'string' && Array.isArray(message.images)) &&
                    url && !stopped && !closing) {
                    const request = {id: ++requestSerial, handoff: message.handoff, delivered: false,
                        openOnly,
                        generation: 0, text: message.text, paths: openOnly ? [] : message.images,
                        escaped: new Set(), drops: new Map(),
                        size: Number.isInteger(message.placement?.width) && message.placement.width > 0 &&
                            Number.isInteger(message.placement?.height) && message.placement.height > 0
                            ? {width: message.placement.width, height: message.placement.height}
                            : {width: Number(windowSize[1]), height: Number(windowSize[2])},
                        deadline: GLib.get_monotonic_time() + 15 * 60 * 1000000};
                    request.done = new Promise(resolve => (request.resolveDone = resolve));
                    const entry = {provider: message.provider, url, request};
                    pendingHandOffs.add(entry);
                    requests = requests.then(() => handOff(entry)).catch(error =>
                        console.warn(`Glint Chromium: ${error.message}`));
                }
            } catch (error) {
                if (!stopped)
                    console.warn(`Glint Chromium input: ${error.message}`);
            }
            if (!stopped)
                read();
        });
    }

    readPipe();
    process.wait_async(null, (source, result) => {
        source.wait_finish(result);
        stop(true);
    });
    (async () => {
        const {processInfo} = await cdp('SystemInfo.getProcessInfo');
        pid = processInfo.find(info => info.type === 'browser')?.id;
        if (pid && browser.flatpak)
            pid = hostPidFor(pid, profile, chromiumProcessEntries(profile));
        if (!pid)
            throw new Error('Browser process id unavailable');
        await cdp('Target.setDiscoverTargets', {discover: true});
        if (stopped)
            return;
        ready = true;
        print(JSON.stringify({engine: 'chromium', pid, browser: browser.name,
            ...(browser.flatpak ? {flatpak: browser.flatpak} : {})}));
        if (browser.flatpak)
            limitFlatpakScope(pid);
        read();
    })().catch(error => {
        if (!stopped) {
            console.warn(`Glint Chromium startup: ${error.message}`);
            stop();
        }
    });
    loop.run();
    return {ready, orphanProfile};
}

GLib.set_application_name('Glint');
if (ARGV[0] === '--browser') {
    browserLauncher();
} else {
    // Shell already registered this browser's class. Standalone runs discover their own.
    const browser = ARGV.length > 2 ? JSON.parse(ARGV[2]) : findChromiumBrowser();
    if (!browser) {
        print(JSON.stringify({engine: null, reason: 'not-found'}));
    } else {
        try {
            if (TEST && GLib.getenv('ANDROMEDA_MAGIC_POINTER_CHROMIUM_FAIL_START') === '1')
                throw new Error('Fixture Chromium start failure');
            let result = run(browser);
            if (!result.ready && result.orphanProfile && clearChromiumOrphan(result.orphanProfile,
                (pid, signal) => {
                    if (TEST)
                        print(JSON.stringify({stage: 'orphan', pid, signal}));
                }, {flatpak: browser.flatpak}))
                result = run(browser);
            if (!result.ready)
                print(JSON.stringify({engine: null, reason: 'start-failed'}));
        } catch (error) {
            console.warn(`Glint Chromium: ${error.message}`);
            print(JSON.stringify({engine: null, reason: 'start-failed'}));
        }
    }
}
