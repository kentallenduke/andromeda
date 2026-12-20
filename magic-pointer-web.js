#!/usr/bin/gjs -m
// WebKit and GTK stay outside the compositor. One JSON request per line on stdin.
import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';

import {WEB_ASSISTANTS} from './lib/assistants.js';
import {handoffFailureReason, handoffScript} from './lib/handoffScript.js';
import {WebMemoryGuard} from './lib/webMemoryGuard.js';
import {canOpenPopupExternally, isBlankPopup} from './lib/webPopupRules.js';

GLib.set_application_name('Glint');

let WebKit;
let popupStaysInApp, createPopup;
try {
    WebKit = (await import('gi://WebKit?version=6.0')).default;
    ({popupStaysInApp, createPopup} = await import('./lib/webPopups.js'));
} catch (error) {
    // The shell owns the clipboard and default-browser fallback.
    WebKit = null;
}

const PROVIDERS = Object.fromEntries(WEB_ASSISTANTS.map(provider =>
    [provider.id, {name: provider.name, url: provider.webUrl}]));
const sessions = new Map();
let webContext = null;

function contextForViews() {
    if (!webContext) {
        const pressure = new WebKit.MemoryPressureSettings();
        pressure.set_memory_limit(2048);
        pressure.set_kill_threshold(1.0);
        pressure.set_poll_interval(5);
        webContext = new WebKit.WebContext({memory_pressure_settings: pressure});
    }
    return webContext;
}

// Only the local integration runner enables URL overrides and protocol diagnostics.
const TEST = GLib.getenv('ANDROMEDA_MAGIC_POINTER_WEB_TEST') === 'local-fixtures';
function requestUrl(request) {
    if (!TEST)
        return request.url === PROVIDERS[request.provider]?.url ? request.url : null;
    try {
        const uri = GLib.Uri.parse(request.url, GLib.UriFlags.NONE);
        return uri.get_scheme() === 'http' && uri.get_host() === '127.0.0.1' ? request.url : null;
    } catch {
        return null;
    }
}

if (!WebKit) {
    print(JSON.stringify({webkit: false}));
} else {
    const app = new Adw.Application({application_id: 'org.gnome.Andromeda.MagicPointer.Web',
        flags: Gio.ApplicationFlags.NON_UNIQUE});
    const windows = new Map();
    const memoryGuard = new WebMemoryGuard();
    const cancellable = new Gio.Cancellable();
    const input = new Gio.DataInputStream({base_stream: new GioUnix.InputStream({fd: 0, close_fd: false})});
    let clipboard = null;
    let clipboardSignal = 0;
    let shuttingDown = false;

    function quitIfEmpty() {
        if (windows.size || shuttingDown)
            return;
        // Restored text and failed attachments still need their Wayland owner.
        if (clipboard.is_local()) {
            if (!clipboardSignal)
                clipboardSignal = clipboard.connect('notify::local', quitIfEmpty);
            return;
        }
        app.quit();
    }

    function openExternal(window, uri) {
        if (TEST || !canOpenPopupExternally(uri))
            return;
        const launcher = new Gtk.UriLauncher({uri});
        launcher.launch(window, null, (source, result) => {
            try {
                source.launch_finish(result);
            } catch (error) {
                console.warn(`Glint link: ${error.message}`);
            }
        });
    }

    let requestSerial = 0;
    let active = null;

    function evaluate(record, script, request = record.pending) {
        record.view.evaluate_javascript(script, -1, null, null, cancellable, (source, result) => {
            try {
                source.evaluate_javascript_finish(result);
            } catch (error) {
                if (request && record.pending === request)
                    fail(record, request, error.message);
            }
        });
    }

    function restoreClipboard(request, failure = false) {
        if (!request.clipboard || !request.ours)
            return false;
        if (failure)
            return false; // The banner explicitly offers this screenshot for manual paste.
        try {
            if (request.clipboard.get_content() !== request.ours)
                return false;
            if (request.savedText !== null)
                request.clipboard.set(request.savedText);
            else
                request.clipboard.set_content(null);
            return true;
        } catch (error) {
            // Clipboard cleanup must not turn a successful send into a failed hand-off.
            console.warn(`Glint clipboard restore: ${error.message}`);
            return false;
        } finally {
            request.ours = null;
        }
    }

    function clearPending(record, reportCancel = false) {
        const request = record.pending;
        record.pending = null;
        if (request) {
            if (reportCancel)
                print(JSON.stringify({stage: 'cancelled', handoff: request.handoff, provider: record.provider}));
            request.cancelled = true;
            restoreClipboard(request);
        }
        if (active?.record === record)
            active = null;
        if (record.pendingTimeout) {
            GLib.source_remove(record.pendingTimeout);
            record.pendingTimeout = 0;
        }
    }

    function fail(record, request, reason) {
        if (record.pending !== request)
            return;
        reason = handoffFailureReason(reason);
        record.banner.revealed = true;
        // Failed attachment leaves the failed image available for Ctrl+V.
        if (request.bytes.length) {
            request.ours = Gdk.ContentProvider.new_for_bytes('image/png', request.bytes[request.failedIndex ?? 0]);
            request.clipboard.set_content(request.ours);
        }
        restoreClipboard(request, true);
        print(JSON.stringify({id: request.id, handoff: request.handoff, provider: record.provider, stage: 'failed', reason,
            image: request.paths[request.failedIndex ?? 0] ?? null}));
        if (TEST)
            print(JSON.stringify({id: request.id, stage: 'failure', reason, banner: record.banner.revealed}));
        request.ours = null;
        clearPending(record);
    }

    function onStage(record, message) {
        const request = record.pending;
        if (!request || message.id !== request.id || message.generation !== request.generation || request.cancelled)
            return;
        if (TEST && message.stage !== 'failed' || message.stage === 'sent')
            print(JSON.stringify({...message, handoff: request.handoff, banner: record.banner.revealed}));
        if (message.stage === 'composer') {
            request.composerFound = true;
        } else if (message.stage === 'paste') {
            const index = message.index;
            if (!Number.isInteger(index) || index < 0 || index >= request.bytes.length)
                return;
            request.pasteIndex = index;
            request.ours = Gdk.ContentProvider.new_for_bytes('image/png', request.bytes[index]);
            request.clipboard.set_content(request.ours);
            record.view.grab_focus();
            evaluate(record, `if (window.__andromedaHandoff?.id === ${request.id} && window.__andromedaHandoff.generation === ${request.generation}) window.__andromedaHandoff.focus();`);
            record.view.execute_editing_command(WebKit.EDITING_COMMAND_PASTE);
        } else if (message.stage === 'attachment-failed') {
            request.failedIndex ??= message.index;
        } else if (message.stage === 'send' && message.attached === request.bytes.length && !request.sendRequested) {
            request.sendRequested = true;
            evaluate(record, `if (window.__andromedaHandoff?.id === ${request.id} && window.__andromedaHandoff.generation === ${request.generation}) window.__andromedaHandoff.send();`);
        } else if (message.stage === 'sent') {
            const restored = restoreClipboard(request);
            clearPending(record);
            if (TEST && restored)
                print(JSON.stringify({id: message.id, stage: 'clipboard-restored', text: request.savedText}));
        } else if (message.stage === 'failed') {
            fail(record, request, message.reason);
        } else if (message.stage === 'pending-composer') {
            request.running = false;
        }
    }

    function destroyPopups(record) {
        for (const popup of [...record.popups])
            popup.close();
    }

    function releaseWindow(record) {
        if (record.released)
            return;
        record.released = true;
        destroyPopups(record);
        clearPending(record, true);
        record.manager.unregister_script_message_handler('andromedaHandoff', null);
        record.manager.disconnect(record.handoffSignal);
        windows.delete(record.provider);
        record.view.terminate_web_process();
        if (!windows.size) {
            memoryGuard.stop();
            quitIfEmpty();
        }
        record.window.content = null;
    }

    function handlePopups(view, window, record, host) {
        view.connect('create', (_view, action) => {
            const uri = action.get_request().get_uri();
            if (!popupStaysInApp(uri, host)) {
                openExternal(window, uri);
                return null;
            }
            const popup = createPopup(view, window, closed => record.popups.delete(closed));
            record.popups.add(popup);
            handlePopups(popup.view, popup.window, record, host);
            return popup.view;
        });
        view.connect('decide-policy', (_view, decision, type) => {
            if (type !== WebKit.PolicyDecisionType.NEW_WINDOW_ACTION)
                return false;
            const uri = decision.get_navigation_action().get_request().get_uri();
            // Let WebKit emit 'create' for the related view.
            if (isBlankPopup(uri))
                return false;
            if (canOpenPopupExternally(uri))
                openExternal(window, uri);
            decision.ignore();
            return true;
        });
    }

    function windowFor(provider) {
        if (windows.has(provider))
            return windows.get(provider);
        if (!sessions.has(provider)) {
            const data = `${GLib.get_user_data_dir()}/andromeda/web/${provider}`;
            const cache = `${GLib.get_user_cache_dir()}/andromeda/web/${provider}`;
            GLib.mkdir_with_parents(data, 0o700);
            GLib.mkdir_with_parents(cache, 0o700);
            const session = WebKit.NetworkSession.new(data, cache);
            session.get_cookie_manager().set_persistent_storage(`${data}/cookies.sqlite`, WebKit.CookiePersistentStorage.SQLITE);
            sessions.set(provider, session);
        }
        const session = sessions.get(provider);
        const manager = new WebKit.UserContentManager();
        const view = new WebKit.WebView({web_context: contextForViews(),
            network_session: session, user_content_manager: manager, vexpand: true});
        const settings = view.get_settings();
        settings.hardware_acceleration_policy = WebKit.HardwareAccelerationPolicy.NEVER;
        settings.enable_webgl = false;
        settings.enable_2d_canvas_acceleration = false;
        const window = new Adw.ApplicationWindow({application: app,
            title: `${PROVIDERS[provider].name} — Glint`,
            default_width: 640, default_height: 845, resizable: true});
        const content = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL});
        content.append(new Adw.HeaderBar());
        const banner = new Adw.Banner({
            title: "Couldn't attach your selection automatically. It's copied: press Ctrl+V.",
            button_label: 'Dismiss', revealed: false,
        });
        banner.connect('button-clicked', () => banner.revealed = false);
        content.append(banner);
        const crashBanner = new Adw.Banner({
            title: 'This page stopped unexpectedly.', button_label: 'Reload', revealed: false,
        });
        crashBanner.connect('button-clicked', () => {
            crashBanner.revealed = false;
            view.reload();
        });
        content.append(crashBanner);
        content.append(view);
        window.content = content;
        const record = {provider, window, view, session, manager, banner, crashBanner, popups: new Set(),
            pending: null, pendingTimeout: 0};
        record.handoffSignal = manager.connect('script-message-received::andromedaHandoff', (_manager, value) => {
            try {
                onStage(record, JSON.parse(value.to_json(0)));
            } catch (error) {
                if (record.pending)
                    fail(record, record.pending, error.message);
            }
        });
        manager.register_script_message_handler('andromedaHandoff', null);
        const host = GLib.Uri.parse(PROVIDERS[provider].url, GLib.UriFlags.NONE).get_host();
        windows.set(provider, record);
        memoryGuard.start();
        window.connect('close-request', () => {
            releaseWindow(record);
            return false;
        });
        handlePopups(view, window, record, host);
        view.connect('web-process-terminated', (_view, reason) => {
            if (reason === WebKit.WebProcessTerminationReason.TERMINATED_BY_API)
                return;
            const id = record.pending?.id;
            const outOfMemory = reason === WebKit.WebProcessTerminationReason.EXCEEDED_MEMORY_LIMIT ||
                memoryGuard.hadRecentKill();
            if (record.pending)
                fail(record, record.pending, 'error');
            crashBanner.title = outOfMemory ? 'This page ran out of memory.' : 'This page stopped unexpectedly.';
            crashBanner.revealed = true;
            if (TEST) {
                print(JSON.stringify({id, provider, stage: 'web-process-terminated',
                    reason: Object.keys(WebKit.WebProcessTerminationReason)
                        .find(name => WebKit.WebProcessTerminationReason[name] === reason),
                    banner: crashBanner.title, revealed: crashBanner.revealed,
                    accelerationPolicy: Object.keys(WebKit.HardwareAccelerationPolicy)
                        .find(name => WebKit.HardwareAccelerationPolicy[name] === settings.hardware_acceleration_policy),
                    webgl: settings.enable_webgl, canvasAcceleration: settings.enable_2d_canvas_acceleration}));
            }
        });
        view.connect('load-changed', (_view, event) => {
            const request = record.pending;
            if (!request || !request.navigationStarted)
                return;
            if (event === WebKit.LoadEvent.STARTED) {
                if (request.sendRequested) {
                    return;
                } else if (request.composerFound) {
                    fail(record, request, 'page-changed');
                } else {
                    request.running = false;
                    request.generation++;
                }
                return;
            }
            if (event !== WebKit.LoadEvent.FINISHED || request.running)
                return;
            const uri = view.get_uri();
            if (!uri)
                return;
            const loaded = GLib.Uri.parse(uri, GLib.UriFlags.NONE);
            if (loaded.get_host() !== (TEST ? '127.0.0.1' : host))
                return;
            request.running = true;
            evaluate(record, handoffScript({id: request.id, generation: request.generation, text: request.text, images: request.images}, 'webkit'), request);
        });
        if (TEST) {
            view.connect('decide-policy', (_view, decision) => {
                const uri = decision.get_request?.()?.get_uri();
                if (uri && !requestUrl({url: uri})) {
                    decision.ignore();
                    return true;
                }
                return false;
            });
        }
        return record;
    }

    function handOff(request) {
        if (request.signIn === true || request.openOnly === true) {
            if (!PROVIDERS[request.provider])
                return;
            const url = requestUrl(request);
            if (!url)
                return;
            const existing = windows.has(request.provider);
            const record = windowFor(request.provider);
            if (!existing)
                record.view.load_uri(url);
            record.window.present();
            print(JSON.stringify({stage: 'opened', handoff: request.handoff, provider: request.provider}));
            return;
        }
        if (!PROVIDERS[request.provider] || typeof request.text !== 'string' || !Array.isArray(request.images))
            return;
        const url = requestUrl(request);
        if (!url)
            return;
        const record = windowFor(request.provider);
        let savedText = typeof request.clipboardText === 'string' ? request.clipboardText : null;
        const previous = active?.request;
        // Shell cannot read text while our previous request owns a PNG clipboard.
        if (previous?.ours && previous.clipboard.get_content() === previous.ours)
            savedText = previous.savedText;
        // Cancel native work and the in-page controller before another request can paste.
        if (active) {
            evaluate(active.record, 'if (window.__andromedaHandoff) window.__andromedaHandoff.cancelled = true;', null);
            clearPending(active.record, true);
        }
        clearPending(record, true);
        record.view.stop_loading();
        const bytes = request.images.map(path => {
            const [ok, data] = GLib.file_get_contents(path);
            if (!ok)
                throw new Error('Could not read selection');
            return new GLib.Bytes(data);
        });
        const pending = {id: ++requestSerial, handoff: request.handoff, generation: 0, text: request.text, bytes,
            paths: request.images,
            images: bytes.map(data => GLib.base64_encode(data.get_data())),
            clipboard: record.window.get_display().get_clipboard(),
            savedText};
        record.pending = pending;
        active = {record, request: pending};
        record.banner.revealed = false;
        record.crashBanner.revealed = false;
        record.window.present();
        record.pendingTimeout = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 15 * 60, () => {
            record.pendingTimeout = 0;
            fail(record, pending, 'sign-in-timeout');
            return GLib.SOURCE_REMOVE;
        });
        pending.navigationStarted = true;
        record.view.load_uri(url);
        print(JSON.stringify({stage: 'accepted', handoff: request.handoff, provider: record.provider}));
        if (TEST)
            print(JSON.stringify({id: pending.id, stage: 'request', banner: record.banner.revealed}));
    }

    function read() {
        input.read_line_async(GLib.PRIORITY_DEFAULT, cancellable, (stream, result) => {
            let line;
            try {
                [line] = stream.read_line_finish_utf8(result);
            } catch (error) {
                app.quit();
                return;
            }
            if (line === null) {
                app.quit();
                return;
            }
            let request;
            try {
                request = JSON.parse(line);
                handOff(request);
            } catch (error) {
                console.warn(`Glint website: ${error.message}`);
                if (request?.handoff)
                    print(JSON.stringify({stage: 'failed', handoff: request.handoff,
                        provider: request.provider, reason: handoffFailureReason(error.message),
                        image: request.images?.[0]}));
            }
            read();
        });
    }

    app.connect('activate', () => {});
    app.connect('startup', () => {
        // Ask pages to animate less (docs/specs/13-magic-pointer.md Rev AC).
        if (Gtk.ReducedMotion)
            Gtk.Settings.get_default().gtk_interface_reduced_motion = Gtk.ReducedMotion.REDUCE;
        app.hold();
        clipboard = Gdk.Display.get_default().get_clipboard();
        print(JSON.stringify({webkit: true, pid: new Gio.Credentials().get_unix_pid()}));
        read();
    });
    app.connect('shutdown', () => {
        shuttingDown = true;
        memoryGuard.stop();
        if (clipboardSignal) {
            clipboard.disconnect(clipboardSignal);
            clipboardSignal = 0;
        }
        cancellable.cancel();
        for (const record of [...windows.values()]) {
            releaseWindow(record);
            record.window.destroy();
        }
    });
    app.run([]);
}
