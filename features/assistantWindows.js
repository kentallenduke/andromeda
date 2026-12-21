import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {ASSISTANTS, WEB_ASSISTANTS} from '../lib/assistants.js';
import {findChromiumBrowser} from '../lib/chromiumBrowser.js';
import {scopedCommand} from '../lib/helperScope.js';
import {WebWindowPlacement} from '../lib/webWindowPlacement.js';
import {handoffFailureReason} from '../lib/handoffScript.js';
import {isHiddenPlayerWindow} from '../lib/hiddenWindows.js';
import {LOCAL_APPLICATION_ID, LOCAL_IMAGE_LIMIT, removeSelections, selectionFile} from '../lib/localModelHandoff.js';
import {AssistantDesktopEntries, desktopEntryBrowser, ensureDesktopEntry} from '../lib/magicPointerDesktopEntry.js';
import {isUserSession} from '../lib/sessionMode.js';
import {copyPrivateText} from './clipboard.js';

const sessions = new WeakMap();

function matchesGtkWindow(window, provider, helper) {
    const local = helper.engine === 'local';
    const id = local ? LOCAL_APPLICATION_ID : 'org.gnome.Andromeda.MagicPointer.Web';
    // Mutter can still list the window of a helper that just stopped.
    return window.get_pid() === helper.pid &&
        (window.get_gtk_application_id() === id || window.get_wm_class() === id) &&
        (local || window.get_title() === `${provider.name} — Glint`);
}

export function acquireAssistantWindows(extension, settings, owner) {
    let windows = sessions.get(extension);
    if (!windows) {
        const entries = new AssistantDesktopEntries(Shell.AppSystem.get_default(), (cancellable, browser) => {
            if (isUserSession(Main.sessionMode))
                return ensureDesktopEntry(extension.path, browser, cancellable);
        }, () => desktopEntryBrowser(settings.get_string('magic-pointer-web-engine'),
            windows._helpers.get('chromium'), findChromiumBrowser));
        windows = new AssistantWindows(extension, settings, entries);
        sessions.set(extension, windows);
    }
    windows._clients.add(owner);
    return windows;
}

export function closeHelperStreams(helper) {
    if (!helper.stopped)
        return;
    for (const [name, busy] of [['input', 'reading'], ['output', 'writing']]) {
        if (helper[busy] || !helper[name] || name === 'input' && helper.flatpak && !helper.exited)
            continue;
        const stream = helper[name];
        helper[name] = null;
        stream.close_async(GLib.PRIORITY_DEFAULT, null, (obj, result) => {
            try {
                obj.close_finish(result);
            } catch (error) {
                // The child may have closed its end already.
            }
        });
    }
}

export class AssistantWindows {
    constructor(extension, settings, entries) {
        this._extension = extension;
        this._settings = settings;
        this._entries = entries;
        this._clients = new Set();
        this._helpers = new Map();
        this._webHandoff = 0;
        this._webLaunch = Promise.resolve();
        this._webPlacements = new Map();
        this._chromiumWindows = new Map();
        this._webReservations = new Set();
        this._clipboardReads = new Set();
        this._chromiumStartFailures = 0;
        this._watchingInstalls = false;
        this._disposed = false;
    }

    release(owner) {
        this._clients.delete(owner);
        if (this._clients.size)
            return;
        sessions.delete(this._extension);
        this._disposed = true;
        this._entries.destroy();
        this._stopInstallWatch();
        for (const finish of this._clipboardReads)
            finish(null);
        for (const helper of this._helpers.values())
            this._stopWebHelper(helper);
        for (const key of this._webPlacements.keys())
            this._stopWebPlacement(key);
    }

    queueDesktopEntry() {
        this._entries.queue();
    }

    // A browser installed after the missing-browser notice works without logging out.
    _watchInstalls() {
        if (this._watchingInstalls || this._disposed)
            return;
        this._watchingInstalls = true;
        Shell.AppSystem.get_default().connectObject('installed-changed', () => {
            this._stopInstallWatch();
            this._chromiumUnavailable = null;
            this._webUnavailable = false;
        }, this);
    }

    _stopInstallWatch() {
        if (!this._watchingInstalls)
            return;
        this._watchingInstalls = false;
        Shell.AppSystem.get_default().disconnectObject(this);
    }

    _engine(provider, choice) {
        if (provider === 'local')
            return 'local';
        // In auto, retry Chromium only after the fallback helper has exited.
        const webkit = this._helpers.get('webkit');
        const chromium = this._helpers.get('chromium');
        const useFallback = !chromium && (this._chromiumUnavailable || webkit && !webkit.exited);
        return choice === 'webkit' || choice === 'auto' && useFallback ? 'webkit' : 'chromium';
    }

    _webWindowRect(monitor = Main.layoutManager.currentMonitor, local = false) {
        const area = global.workspace_manager.get_active_workspace().get_work_area_for_monitor(monitor.index);
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const margin = 16 * scale;
        const [defaultWidth, defaultHeight] = local ? [420, 520] : [640, 845];
        const ratio = Math.min(scale, area.height * 0.9 / defaultHeight, (area.width - 2 * margin) / defaultWidth);
        const width = Math.round(defaultWidth * ratio), height = Math.round(defaultHeight * ratio);
        return {x: Math.round(area.x + area.width - width - margin),
            y: Math.round(area.y + area.height - height - margin), width, height};
    }

    _spawnWebHelper(engine, url, placement, scope, browser) {
        const launcher = new Gio.SubprocessLauncher({flags:
            Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE});
        const script = engine === 'webkit' ? 'web' : engine;
        const command = ['gjs', '-m', `${this._extension.path}/magic-pointer-${script}.js`];
        if (engine === 'chromium') {
            const {width, height} = placement ?? this._webWindowRect();
            command.push(url, `--window-size=${width},${height}`);
            // An explicit null means discovery already ran and found no browser.
            if (browser !== undefined)
                command.push(JSON.stringify(browser));
        }
        try {
            return launcher.spawnv(scopedCommand(command,
                {memoryHigh: '3G', memoryMax: '4G', swapMax: '1G', unit: scope}));
        } finally {
            launcher.close();
        }
    }

    _startWebHelper(engine, url, placement, browser) {
        const current = this._helpers.get(engine);
        if (current && !current.exited)
            return current;
        if (current)
            this._stopWebHelper(current);
        const scope = `andromeda-glint-${GLib.uuid_string_random()}.scope`;
        const process = this._spawnWebHelper(engine, url, placement, scope, browser);
        const helper = {process, scope, processPid: Number(process.get_identifier()), engine, browser,
            requests: new Map(), retries: [], placementWindows: new WeakMap(), cancellable: new Gio.Cancellable(),
            input: new Gio.DataInputStream({base_stream: process.get_stdout_pipe()}),
            output: process.get_stdin_pipe()};
        this._helpers.set(engine, helper);
        helper.ready = new Promise(resolve => {
            helper.resolveReady = ready => {
                if (helper.readyTimeout)
                    GLib.source_remove(helper.readyTimeout);
                helper.readyTimeout = 0;
                helper.resolveReady = null;
                resolve(ready);
            };
            helper.readyTimeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 10000, () => {
                helper.readyTimeout = 0;
                helper.resolveReady(false);
                return GLib.SOURCE_REMOVE;
            });
        });
        this._readWebHelper(helper);
        process.wait_async(null, (source, result) => {
            try {
                source.wait_finish(result);
            } catch (error) {
                // disable() terminates the child.
            }
            helper.exited = true;
            // Drain stdout through EOF, including a final failed report.
            closeHelperStreams(helper);
        });
        return helper;
    }

    _readWebHelper(helper) {
        const local = helper.engine === 'local';
        helper.reading = true;
        // Drain any selection paths the local window sent just before shutdown.
        helper.input.read_line_async(GLib.PRIORITY_DEFAULT, local ? null : helper.cancellable, (stream, result) => {
            helper.reading = false;
            let eof = false;
            try {
                const [line] = stream.read_line_finish_utf8(result);
                eof = line === null;
                const stopping = helper.stopped || this._disposed;
                if (!eof && stopping && local) {
                    const message = JSON.parse(line);
                    if (message.stage === 'ask-instead')
                        this._askInstead(helper, message);
                } else if (!eof && !stopping) {
                    const message = JSON.parse(line);
                    if (helper.resolveReady) {
                        if (helper.engine === 'chromium' && message.engine === 'chromium' &&
                            Number.isInteger(message.pid) && message.pid > 0) {
                            helper.pid = message.pid;
                            helper.flatpak = Boolean(message.flatpak);
                            helper.available = true;
                            this._chromiumStartFailures = 0;
                            helper.resolveReady(true);
                        } else if (helper.engine === 'local' && message.engine === 'local' ||
                            helper.engine === 'webkit' && message.webkit === true) {
                            helper.pid = message.pid;
                            helper.available = true;
                            helper.resolveReady(true);
                            for (const watch of this._webPlacements.values())
                                if (watch.helper === helper)
                                    watch.check();
                        } else if (message.engine === null || message.webkit === false) {
                            if (helper.engine === 'chromium') {
                                if (message.reason === 'not-found') {
                                    this._chromiumUnavailable = 'not-found';
                                    this._watchInstalls();
                                } else if (message.reason === 'start-failed') {
                                    this._chromiumStartFailures++;
                                    if (this._chromiumStartFailures >= 3 && !this._chromiumUnavailable) {
                                        this._chromiumUnavailable = 'start-failed';
                                        console.warn('Glint: Chromium failed to start three times; using WebKit for this session');
                                    }
                                }
                            }
                            helper.resolveReady(false);
                        }
                    }
                    this._dispatchWebStage(helper, message);
                }
            } catch (error) {
                if (!helper.stopped)
                    console.warn(`Glint ${local ? 'local window' : 'website'}: ${error.message}`);
                eof = true;
            }
            if (eof && this._helpers.get(helper.engine) === helper) {
                const retries = helper.retries.splice(0);
                // A running browser's silent exit is not an attachment failure.
                // Cancellation of an in-flight write must not launch the URI fallback.
                for (const pending of helper.requests.values()) {
                    if (pending.request.signIn && helper.available) {
                        this._signInFailed(pending.request, 'browser-closed');
                        pending.handled = true;
                    } else if (helper.engine === 'chromium' && helper.pid) {
                        pending.handled = true;
                    }
                }
                // Startup can end before readiness. The sender still owns the
                // current selection while choosing another engine.
                const keep = !helper.available && !this._disposed ? helper.requests.values().next().value?.request : null;
                this._stopWebHelper(helper, keep);
                for (const request of retries) {
                    if (this._disposed) {
                        removeSelections(request.images ?? []);
                        request._acknowledge?.('web-failed');
                    } else {
                        this.launch(request, null, true);
                    }
                }
            }
            if (!eof && (local || !helper.stopped))
                this._readWebHelper(helper);
            if (helper.stopped)
                closeHelperStreams(helper);
        });
    }

    _dispatchWebStage(helper, message) {
        if (helper.engine === 'local' && message.stage === 'ask-instead') {
            this._askInstead(helper, message);
        } else if (helper.engine === 'local' && ['settings', 'glint-settings'].includes(message.stage)) {
            if (isUserSession(Main.sessionMode)) {
                this._settings.set_string('prefs-initial-page',
                    message.stage === 'settings' ? 'glint/glint-local-status' : 'glint');
                this._extension.openPreferences();
            }
        } else if (message.stage === 'icon') {
            if (helper.engine === 'chromium' && WEB_ASSISTANTS.some(provider => provider.id === message.provider))
                this.queueDesktopEntry();
        } else {
            const pending = helper.requests.get(message.handoff);
            if (helper.engine === 'chromium') {
                for (const watch of this._webPlacements.values()) {
                    if (watch.helper !== helper)
                        continue;
                    if (message.stage === 'startup')
                        watch.startup(message.title);
                    else if (watch.provider === message.provider) {
                        if (message.stage === 'page' && pending?.request.provider === message.provider)
                            watch.page(message.title);
                        else if (message.stage === 'title')
                            watch.title(message.title);
                    }
                }
            }
            if (message.stage === 'accepted' && pending) {
                pending.request._acknowledge?.('web-started');
            } else if (['sent', 'opened', 'cancelled'].includes(message.stage) && pending) {
                helper.requests.delete(message.handoff);
                pending.handled = true;
                pending.request._acknowledge?.(message.stage === 'cancelled' ? 'web-failed' : 'web-started');
                removeSelections(pending.request.images ?? []);
            } else if (message.stage === 'failed' && pending) {
                helper.requests.delete(message.handoff);
                pending.handled = true;
                const reason = handoffFailureReason(message.reason);
                console.warn(`Glint: ${pending.request.provider} hand-off failed: ${reason}`);
                if (helper.engine === 'chromium' && reason === 'browser-closed' &&
                    !pending.retried) {
                    // Collect only the helper's explicit failures, in report order.
                    // Drain through EOF so all retries share the next helper.
                    helper.retries.push(pending.request);
                } else if (pending.request.signIn) {
                    this._signInFailed(pending.request, reason);
                } else if (helper.engine === 'local') {
                    pending.request._acknowledge?.('web-failed');
                    removeSelections(pending.request.images);
                    Main.notifyError('Glint', "Couldn't open the local model window");
                } else {
                    // Acknowledging first would count the question as canceled.
                    this._webAttachmentFailed(message.image);
                    pending.request._acknowledge?.('web-failed');
                    removeSelections(pending.request.images);
                }
            }
        }
    }

    _signInFailed(request, message) {
        const provider = ASSISTANTS.find(assistant => assistant.id === request.provider);
        Main.notifyError('Glint', `Couldn't open ${provider.name}: ${message}`);
    }

    _askInstead(helper, message) {
        const {id, handoff, images} = message;
        if (helper.stopped) {
            if (Array.isArray(images))
                removeSelections(images);
            return;
        }
        let acknowledged = false;
        const acknowledge = stage => {
            if (acknowledged || helper.stopped)
                return;
            acknowledged = true;
            // Serialize this reply with requests to the local window.
            this._webLaunch = this._webLaunch.then(() => {
                if (!helper.stopped)
                    return this._writeWebHelper(helper, {stage, id, handoff});
            }).catch(error => console.warn(`Glint local window: ${error.message}`));
        };
        this.askInstead(message, acknowledge);
    }

    askInstead({provider: providerId, text, images, private: isPrivate}, acknowledge) {
        const provider = WEB_ASSISTANTS.find(item => item.id === providerId);
        if (this._disposed || !Array.isArray(images) || !provider || typeof text !== 'string' ||
            images.length > LOCAL_IMAGE_LIMIT || !isUserSession(Main.sessionMode)) {
            if (Array.isArray(images))
                removeSelections(images);
            acknowledge('web-failed');
            return;
        }
        try {
            for (const path of images)
                selectionFile(path);
        } catch (error) {
            removeSelections(images);
            console.warn(`Glint selection: ${error.message}`);
            acknowledge('web-failed');
            return;
        }
        this.launch({provider: provider.id, url: provider.webUrl, text, images,
            _omitClipboard: isPrivate === true, _acknowledge: acknowledge});
    }

    _webAttachmentFailed(image) {
        if (image) {
            try {
                const [ok, bytes] = GLib.file_get_contents(image);
                if (ok)
                    St.Clipboard.get_default().set_content(St.ClipboardType.CLIPBOARD, 'image/png', bytes);
            } catch (error) {
                console.warn(`Glint clipboard: ${error.message}`);
            }
        }
        Main.notify('Glint', "Couldn't attach your selection automatically. It's copied: press Ctrl+V.");
    }

    launch(request, monitor = null, retried = false) {
        // A second activation can arrive while the first browser is still starting.
        const launch = this._webLaunch.then(() => {
            if (!retried && !request.placement && !this._disposed) {
                const target = monitor ?? Main.layoutManager.currentMonitor;
                request.placement = {monitor: target.index, ...this._webWindowRect(target, request.provider === 'local')};
            }
            return this._sendWeb(request, retried);
        });
        this._webLaunch = launch.catch(() => {
            removeSelections(request.images ?? []);
            request._acknowledge?.('web-failed');
        });
        return launch;
    }

    _writeWebHelper(helper, message) {
        return new Promise((resolve, reject) => {
            const bytes = new TextEncoder().encode(`${JSON.stringify(message)}\n`);
            helper.writing = true;
            helper.output.write_all_async(bytes, GLib.PRIORITY_DEFAULT, helper.cancellable, (stream, result) => {
                helper.writing = false;
                try {
                    stream.write_all_finish(result);
                    resolve();
                } catch (error) {
                    reject(error);
                } finally {
                    closeHelperStreams(helper);
                }
            });
        });
    }

    async _sendWeb(request, retried = false) {
        let attempt = null;
        let helper = null;
        let waitingForFallback = false;
        const local = request.provider === 'local';
        try {
            if (local && !isUserSession(Main.sessionMode))
                return;
            if (this._disposed || request._cancelled?.())
                return;
            if (!retried)
                request.handoff = ++this._webHandoff;
            if (!local && !retried && !request.signIn && !request._omitClipboard)
                request.clipboardText = await this._readClipboardText();
            if (this._disposed || request._cancelled?.())
                return;
            const choice = this._settings.get_string('magic-pointer-web-engine');
            const allowFallback = choice === 'auto';
            let engine = this._engine(request.provider, choice);
            const provider = ASSISTANTS.find(assistant => assistant.id === request.provider);
            let writing;
            while (true) {
                if (engine === 'webkit' && this._webUnavailable)
                    throw new Error('WebKit is unavailable');
                // Chromium opens --app on spawn. A reused helper opens it on stdin.
                const browser = await this._entries.prepare(engine, provider, this._helpers.get(engine));
                if (this._disposed || request._cancelled?.() || !isUserSession(Main.sessionMode))
                    return;
                try {
                    helper = this._startWebHelper(engine, request.url, request.placement, browser);
                    attempt = {request, retried};
                    helper.requests.set(request.handoff, attempt);
                    // Send before yielding for readiness: the initial --app window must
                    // also be created after this hand-off's watch starts.
                    this._watchWebWindow(provider, helper, request.url, request.placement, request._mapped);
                    writing = this._writeWebHelper(helper, request);
                    // A helper that never reads stdin can fill the pipe. Its readiness
                    // timeout must still cancel that write and allow the fallback.
                    writing.catch(() => {});
                    const ready = await helper.ready;
                    if (this._disposed || attempt.handled)
                        return;
                    if (ready && !helper.stopped)
                        break;
                } catch (error) {
                    if (this._disposed || attempt?.handled)
                        return;
                    if (engine !== 'chromium' || !allowFallback)
                        throw error;
                }
                if (helper)
                    this._stopWebHelper(helper, request);
                if (this._disposed || request._cancelled?.())
                    return;
                if (engine === 'chromium' && allowFallback) {
                    engine = 'webkit';
                } else {
                    if (engine === 'webkit')
                        this._webUnavailable = true;
                    throw new Error(`${engine} is unavailable`);
                }
            }
            await writing;
        } catch (error) {
            if (attempt?.handled)
                return;
            if (helper)
                this._stopWebHelper(helper, request._finalFailure ? request : null);
            if (this._disposed || request._cancelled?.())
                return;
            if (request.signIn) {
                this._signInFailed(request, error.message);
                return;
            }
            if (local) {
                console.warn(`Glint local window: ${error.message}`);
                Main.notifyError('Glint', "Couldn't open the local model window");
                return;
            }
            if (request._omitClipboard)
                copyPrivateText(request.text);
            else
                St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, request.text);
            Main.notify('Glint', request._omitClipboard ? 'Paste your question with Ctrl+V' : 'Paste your selection with Ctrl+V');
            const context = global.create_app_launch_context(global.get_current_time(), -1);
            waitingForFallback = !!request._finalFailure;
            Gio.AppInfo.launch_default_for_uri_async(request.url, context, null, (_source, result) => {
                try {
                    Gio.AppInfo.launch_default_for_uri_finish(result);
                    request._mapped?.();
                } catch (launchError) {
                    if (waitingForFallback)
                        request._acknowledge?.('web-failed');
                    Main.notifyError('Glint', launchError.message);
                }
            });
        } finally {
            if (!attempt?.handled && !helper?.requests.has(request.handoff)) {
                removeSelections(request.images ?? []);
                if (!waitingForFallback)
                    request._acknowledge?.('web-failed');
            }
        }
    }

    _readClipboardText() {
        return new Promise(resolve => {
            let timeout = 0;
            const finish = text => {
                if (!this._clipboardReads.delete(finish))
                    return;
                if (timeout)
                    GLib.source_remove(timeout);
                resolve(typeof text === 'string' ? text : null);
            };
            this._clipboardReads.add(finish);
            timeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 200, () => {
                timeout = 0;
                finish(null);
                return GLib.SOURCE_REMOVE;
            });
            try {
                St.Clipboard.get_default().get_text(St.ClipboardType.CLIPBOARD, (_clipboard, text) => finish(text));
            } catch {
                finish(null);
            }
        });
    }

    _watchWebWindow(provider, helper, url = provider.webUrl, placement = null, onMapped = null) {
        const key = helper.engine === 'webkit' ? `webkit-${provider.id}` : provider.id;
        // Overlapping sends still wait for the same provider window.
        const waiting = this._webPlacements.get(key);
        if (waiting?.helper === helper) {
            if (onMapped)
                waiting.mappedCallbacks.push(onMapped);
            return;
        }
        this._stopWebPlacement(key);
        const monitor = placement ? {index: placement.monitor} : Main.layoutManager.currentMonitor;
        placement ??= this._webWindowRect(monitor, helper.engine === 'local');
        const chromium = helper.engine === 'chromium';
        const identify = window => !isHiddenPlayerWindow(window) && window.get_window_type() === Meta.WindowType.NORMAL &&
            !window.get_transient_for() && !this._webReservations.has(window) &&
            ![...this._chromiumWindows.values()].some(entry => entry.window === window) && (chromium
            ? helper.pid && window.get_pid() === helper.pid
            : matchesGtkWindow(window, provider, helper));
        const existing = chromium ? this._chromiumWindows.get(provider.id)?.window
            : global.display.list_all_windows().find(identify);
        if (existing && !isHiddenPlayerWindow(existing)) {
            existing.unminimize();
            Main.activateWindow(existing);
            onMapped?.();
            return;
        }
        // Gtk.present() remaps a reused hidden window, which gets a new Meta.Window.
        const candidates = new Map();
        // Chromium uses the URL without its scheme until the document has a title.
        const placeholderTitle = (url ?? '').replace(/^https?:\/\//, '');
        const providerTitle = title => title && title !== placeholderTitle ? title : '';
        const watch = {monitor, helper, provider: provider.id, candidates,
            mappedCallbacks: onMapped ? [onMapped] : [],
            laters: new Set(), pageReady: !chromium, creationSerial: 0,
            providerTitle: '', startupTitles: new Set(), fallbackReady: false,
            page: title => {
                watch.providerTitle = providerTitle(title);
                if (!watch.pageReady) {
                    watch.pageReady = true;
                    stopAfter(60);
                    watch.fallback = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 3000, () => {
                        watch.fallback = 0;
                        watch.fallbackReady = true;
                        checkCandidates();
                        return GLib.SOURCE_REMOVE;
                    });
                }
                checkCandidates();
            },
            title: title => {
                watch.providerTitle = providerTitle(title);
                checkCandidates();
            },
            startup: title => {
                watch.startupTitles.add(title ?? '');
                checkCandidates();
            }};
        this._webPlacements.set(key, watch);
        const matchesTitle = (title, pageTitle) => title === pageTitle ||
            !!pageTitle && title.startsWith(`${pageTitle} - `);
        const place = (window, fallback = false) => {
            const candidate = candidates.get(window);
            if (!watch.pageReady || !candidate?.mapped || !candidate.early.ready || candidate.placed || !identify(window))
                return;
            if (chromium) {
                const title = window.get_title() ?? '';
                if ([...watch.startupTitles].some(startup => matchesTitle(title, startup)) ||
                    !fallback && (!title || !watch.providerTitle || !matchesTitle(title, watch.providerTitle)))
                    return;
            }
            // Reserve synchronously: other watches see this map/title event too,
            // before the later records the window in the provider map.
            if (watch.selected && watch.selected !== window)
                return;
            watch.selected = window;
            this._webReservations.add(window);
            candidate.placed = true;
            const later = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
                watch.laters.delete(later);
                // A remapped window can be unmanaged before this later runs; restacking it
                // then fails mutter's stack_position assertion.
                if (this._webPlacements.get(key) !== watch || this._disposed ||
                    watch.selected !== window || !this._webReservations.has(window) || !candidates.has(window) ||
                    isHiddenPlayerWindow(window))
                    return GLib.SOURCE_REMOVE;
                if (chromium) {
                    const signal = window.connect('unmanaged', () => {
                        window.disconnect(signal);
                        this._chromiumWindows.delete(provider.id);
                        this._webReservations.delete(window);
                    });
                    this._chromiumWindows.set(provider.id, {window, signal, helper, placement: fallback ? 'fallback' : 'title'});
                }
                Main.activateWindow(window);
                for (const callback of watch.mappedCallbacks)
                    callback();
                this._stopWebPlacement(key);
                return GLib.SOURCE_REMOVE;
            });
            watch.laters.add(later);
        };
        const checkCandidates = () => {
            // CDP attachment, window creation and map events can arrive in any order.
            const newest = [...candidates].sort((a, b) => b[1].created - a[1].created);
            for (const [window] of newest)
                place(window);
            if (chromium && !watch.selected && watch.fallbackReady)
                for (const [window] of newest)
                    place(window, true);
        };
        watch.check = checkCandidates;
        watch.created = global.display.connect('window-created', (_display, window) => {
            if (isHiddenPlayerWindow(window))
                return;
            const candidate = {created: ++watch.creationSerial, mapped: false, placed: false, signals: []};
            candidates.set(window, candidate);
            candidate.early = helper.placementWindows.get(window);
            if (!candidate.early) {
                candidate.early = new WebWindowPlacement(window, helper, monitor, placement, () => {
                    for (const other of this._webPlacements.values())
                        if (other.helper === helper)
                            other.check();
                });
                candidate.ownsEarly = true;
                helper.placementWindows.set(window, candidate.early);
                candidate.early.start();
            }
            for (const name of chromium ? ['notify::title'] : ['notify::gtk-application-id', 'notify::wm-class', 'notify::title'])
                candidate.signals.push(window.connect(name, checkCandidates));
            candidate.signals.push(window.connect('unmanaged', () => {
                if (candidate.ownsEarly)
                    candidate.early.stop(true);
                for (const id of candidate.signals)
                    window.disconnect(id);
                candidates.delete(window);
                if (watch.selected === window) {
                    this._webReservations.delete(window);
                    watch.selected = null;
                }
            }));
        });
        watch.map = global.window_manager.connect('map', (_wm, actor) => {
            const window = actor.meta_window;
            const candidate = candidates.get(window);
            if (candidate) {
                candidate.mapped = true;
                candidate.early.map(actor);
                checkCandidates();
            }
        });
        const stopAfter = seconds => {
            if (watch.timeout)
                GLib.source_remove(watch.timeout);
            watch.timeout = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, seconds, () => {
                watch.timeout = 0;
                this._stopWebPlacement(key);
                return GLib.SOURCE_REMOVE;
            });
        };
        // Allow helper readiness and the full sign-in wait, then a minute to map.
        stopAfter(chromium ? 16 * 60 : 60);
    }

    _stopWebPlacement(key) {
        const watch = this._webPlacements.get(key);
        if (!watch)
            return;
        this._webPlacements.delete(key);
        // A placed Chromium window keeps its reservation until unmanaged.
        if (watch.selected && this._chromiumWindows.get(watch.provider)?.window !== watch.selected)
            this._webReservations.delete(watch.selected);
        global.display.disconnect(watch.created);
        global.window_manager.disconnect(watch.map);
        if (watch.timeout)
            GLib.source_remove(watch.timeout);
        if (watch.fallback)
            GLib.source_remove(watch.fallback);
        for (const later of watch.laters)
            global.compositor.get_laters().remove(later);
        for (const [window, candidate] of watch.candidates) {
            if (candidate.ownsEarly) {
                const successor = [...this._webPlacements.values()].find(other =>
                    other.helper === watch.helper && other.candidates.get(window)?.early === candidate.early);
                if (successor)
                    successor.candidates.get(window).ownsEarly = true;
                else
                    candidate.early.stop();
            }
            for (const signal of candidate.signals)
                window.disconnect(signal);
        }
    }

    _stopWebHelper(helper, keep = null) {
        if (helper.stopped)
            return;
        this._helpers.delete(helper.engine);
        try {
            helper.stopped = true;
            for (const {request} of helper.requests.values()) {
                if (request !== keep) {
                    removeSelections(request.images ?? []);
                    request._acknowledge?.('web-failed');
                }
            }
            helper.requests.clear();
            for (const request of helper.retries) {
                removeSelections(request.images ?? []);
                request._acknowledge?.('web-failed');
            }
            helper.retries = [];
            helper.resolveReady?.(false);
            helper.cancellable.cancel();
            // Closing stdin lets the Flatpak helper remove any staged drops.
            if (!helper.exited && !helper.flatpak)
                helper.process.force_exit();
            closeHelperStreams(helper);
        } finally {
            for (const [provider, watch] of this._webPlacements) {
                if (watch.helper === helper)
                    this._stopWebPlacement(provider);
            }
            for (const [provider, entry] of this._chromiumWindows) {
                if (entry.helper !== helper)
                    continue;
                entry.window.disconnect(entry.signal);
                this._chromiumWindows.delete(provider);
                this._webReservations.delete(entry.window);
            }
        }
    }
}
