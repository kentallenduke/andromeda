#!/bin/bash
# Real Andromeda + Chromium Wayland windows in an isolated headless Shell; loopback sites only.
# Run outside the Codex sandbox. Requires GNOME Shell 51, a supported browser and WebKitGTK 6.
# No gsettings CLI, real dconf, user browser profiles, or provider sites are used.
# Set FLATPAK_USER_DIR to a scratch Chromium install to check the Flatpak gates.
set -euo pipefail
mp_shell_repo=$(realpath "$(dirname "$0")/../..")
mp_shell_flatpak_env=()
if [[ -n ${FLATPAK_USER_DIR:-} ]]; then
    mp_shell_flatpak_env=(FLATPAK_USER_DIR="$(realpath "$FLATPAK_USER_DIR")"
        MP_SHELL_FLATPAK_RUNTIME="${XDG_RUNTIME_DIR:?Flatpak needs the host runtime directory}"
        MP_SHELL_FLATPAK_BUS="${DBUS_SESSION_BUS_ADDRESS:?Flatpak needs the host session bus}")
    mp_shell_tmp=$(mktemp -d "$HOME/.mp-chromium-shell.XXXXXX")
else
    mp_shell_tmp=$(mktemp -d /tmp/mp-chromium-shell.XXXXXX)
fi
mp_shell_cleanup() {
    local mp_shell_status=$?
    trap - EXIT
    if mountpoint -q "$mp_shell_tmp/runtime/doc"; then
        fusermount3 -uz "$mp_shell_tmp/runtime/doc" 2>/dev/null ||
            umount -l "$mp_shell_tmp/runtime/doc" 2>/dev/null || true
    fi
    rm -rf "$mp_shell_tmp" 2>/dev/null || true
    exit "$mp_shell_status"
}
trap mp_shell_cleanup EXIT
mkdir -p "$mp_shell_tmp"/{runtime,config/glib-2.0/settings,data/gnome-shell/extensions,cache,bin,empty}
chmod 700 "$mp_shell_tmp/runtime"
ln -s "$mp_shell_repo" "$mp_shell_tmp/data/gnome-shell/extensions/andromeda@kent"
# Extension.getSettings() prefers its local schema cache. This repository ignores it;
# refuse to create/overwrite an unignored cache if that policy ever changes.
if ! git -C "$mp_shell_repo" check-ignore -q schemas/gschemas.compiled; then
    echo 'FAIL: schemas/gschemas.compiled must be gitignored before compiling the repo-local cache' >&2
    exit 1
fi
glib-compile-schemas --strict "$mp_shell_repo/schemas"
mp_shell_driver="$mp_shell_tmp/data/gnome-shell/extensions/mp-chromium-shell-test@andromeda"
mkdir -p "$mp_shell_driver"
cat > "$mp_shell_driver/metadata.json" <<'META'
{"uuid":"mp-chromium-shell-test@andromeda","name":"Glint Chromium Shell fixture","description":"Isolated test driver","shell-version":["51"]}
META
cat > "$mp_shell_driver/extension.js" <<'DRIVER'
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const now = () => GLib.get_monotonic_time() / 1000;
const uuid = 'andromeda@kent';
const rect = box => ({x: box.x, y: box.y, width: box.width, height: box.height});
const windowId = window => window?.get_stable_sequence() ?? null;
const facts = window => ({id: windowId(window), pid: window.get_pid(), title: window.get_title(),
    rect: rect(window.get_frame_rect()), wm_class: window.get_wm_class(),
    gtk_application_id: window.get_gtk_application_id(),
    transient: windowId(window.get_transient_for()), minimized: window.minimized,
    monitor: window.get_monitor()});

export default class FixtureDesktop extends Extension {
    enable() {
        this._lines = [];
        this._helpers = [];
        this._spawns = [];
        this._moves = [];
        this._created = [];
        this._maps = [];
        this._frames = [];
        this._visibleMoves = [];
        this._frameWindows = new Map();
        this._hooks = [];
        this._launches = [];
        this._fixture = {};
        this._cache = GLib.get_user_cache_dir();
        global.display.connectObject('window-created', (_display, window) =>
            this._created.push({time: now(), ...facts(window)}), this);
        this._mapId = global.window_manager.connect_after('map', (_wm, actor) => {
            const window = actor.meta_window;
            this._maps.push({time: now(), ...facts(window), opacity: actor.opacity});
            if (window.get_window_type() !== Meta.WindowType.NORMAL || window.get_transient_for())
                return;
            this._frameWindows.set(window, {actor});
            window.connectObject('unmanaged', () => {
                window.disconnectObject(this);
                this._frameWindows.delete(window);
            }, this);
        });
        this._paint = global.stage.connect('after-paint', () => {
            for (const [window, entry] of this._frameWindows) {
                if (!entry.actor.visible || entry.actor.opacity === 0)
                    continue;
                const frame = rect(window.get_frame_rect());
                if (!entry.last) {
                    this._frames.push({time: now(), ...facts(window), opacity: entry.actor.opacity});
                } else if (Object.keys(frame).some(key => frame[key] !== entry.last[key])) {
                    this._visibleMoves.push({time: now(), ...facts(window)});
                }
                entry.last = frame;
            }
        });
        // Observe JS placement calls, including ones made before a title or map exists.
        // In particular, checking only the final rect would miss a moved startup page.
        this._moveMethods = new Map();
        for (const name of ['move_frame', 'move_resize_frame', 'move_to_monitor']) {
            const original = Meta.Window.prototype[name];
            const driver = this;
            Meta.Window.prototype[name] = function (...args) {
                driver._moves.push({time: now(), method: name, args, ...facts(this)});
                return original.apply(this, args);
            };
            this._moveMethods.set(name, original);
        }
        const desktop = () => Main.overview.hide();
        if (Main.layoutManager._startingUp)
            Main.layoutManager.connectObject('startup-complete', desktop, this);
        else
            desktop();
        this._source = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 50, () => {
            const commandPath = `${this._cache}/command.json`;
            if (!GLib.file_test(commandPath, GLib.FileTest.EXISTS))
                return GLib.SOURCE_CONTINUE;
            let command;
            const reply = response => {
                const path = `${this._cache}/response.json`;
                GLib.file_set_contents(`${path}.tmp`, JSON.stringify({seq: command.seq, ...response}));
                GLib.rename(`${path}.tmp`, path);
            };
            try {
                command = JSON.parse(new TextDecoder().decode(GLib.file_get_contents(commandPath)[1]));
                GLib.unlink(commandPath);
                this._command(command, reply);
            } catch (error) {
                reply({error: error.stack ?? error.message});
            }
            return GLib.SOURCE_CONTINUE;
        });
    }

    _overlay() {
        const extension = Main.extensionManager.lookup(uuid)?.stateObj;
        const overlay = extension?._features?.get('magic-pointer')?._overlay;
        if (!overlay)
            throw new Error('Real magic-pointer overlay is unavailable');
        const windows = overlay._assistantWindows;
        if (!this._hooks.some(hook => hook.windows === windows)) {
            // _launchWeb normally follows capture/open. Supply only that prepared
            // hand-off's monitor/scale, without opening the selection UI or vision.
            overlay._monitor = {...Main.layoutManager.primaryMonitor};
            overlay._scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
            const read = windows._readWebHelper;
            const spawn = windows._spawnWebHelper;
            const driver = this;
            windows._readWebHelper = function (helper) {
                if (!driver._helpers.some(entry => entry.helper === helper)) {
                    const id = driver._helpers.length + 1;
                    const input = helper.input;
                    const finish = input.read_line_finish_utf8;
                    driver._helpers.push({id, helper, processPid: Number(helper.process.get_identifier())});
                    input.read_line_finish_utf8 = function (result) {
                        const value = finish.call(this, result);
                        if (value[0] !== null)
                            driver._lines.push({helper: id, time: now(), message: JSON.parse(value[0])});
                        return value;
                    };
                    driver._hooks.push({input, finish});
                }
                return read.call(this, helper);
            };
            // Rev BG: Shell resolves the browser once and hands it to the child, so a missing
            // browser is simulated in Shell's resolver, not only through the child's PATH.
            const findBrowser = windows._entries._findBrowser;
            windows._entries._findBrowser = () => driver._fixture.noBrowser ? null : findBrowser();
            windows._spawnWebHelper = function (engine, url, placement, scope, browser) {
                // Keep the real _spawnWebHelper/scopedCommand path. Only change the
                // child environment on its launcher, never this threaded Shell's env.
                const launch = Gio.SubprocessLauncher.prototype.spawnv;
                Gio.SubprocessLauncher.prototype.spawnv = function (argv) {
                    if (engine === 'chromium') {
                        if (GLib.getenv('FLATPAK_USER_DIR')) {
                            this.setenv('XDG_RUNTIME_DIR', GLib.getenv('MP_SHELL_FLATPAK_RUNTIME'), true);
                            this.setenv('DBUS_SESSION_BUS_ADDRESS', GLib.getenv('MP_SHELL_FLATPAK_BUS'), true);
                            this.setenv('WAYLAND_DISPLAY',
                                `${GLib.get_user_runtime_dir()}/${GLib.getenv('WAYLAND_DISPLAY')}`, true);
                        }
                        if (driver._fixture.failStartOnce &&
                            GLib.getenv('ANDROMEDA_MAGIC_POINTER_WEB_TEST') === 'local-fixtures') {
                            this.setenv('ANDROMEDA_MAGIC_POINTER_CHROMIUM_FAIL_START', '1', true);
                            driver._fixture.failStartOnce = false;
                        }
                        if (driver._fixture.startupUrl)
                            this.setenv('ANDROMEDA_MAGIC_POINTER_CHROMIUM_FIRST_URL', driver._fixture.startupUrl, true);
                        if (driver._fixture.retryDelay)
                            this.setenv('ANDROMEDA_MAGIC_POINTER_CHROMIUM_RETRY_DELAY_MS',
                                String(driver._fixture.retryDelay), true);
                        if (driver._fixture.noBrowser) {
                            this.setenv('PATH', `${GLib.get_home_dir()}/bin`, true);
                            this.setenv('XDG_DATA_DIRS', `${GLib.get_home_dir()}/empty`, true);
                            this.setenv('XDG_CONFIG_DIRS', `${GLib.get_home_dir()}/empty`, true);
                        }
                    }
                    const process = launch.call(this, argv);
                    driver._spawns.push({time: now(), engine, argv, processPid: Number(process.get_identifier()),
                        fixture: {...driver._fixture}, browser: browser ? browser.executable : null});
                    return process;
                };
                try {
                    return spawn.call(this, engine, url, placement, scope, browser);
                } finally {
                    Gio.SubprocessLauncher.prototype.spawnv = launch;
                }
            };
            this._hooks.push({windows, read, spawn, findBrowser});
        }
        return overlay;
    }

    _snapshot() {
        const ext = Main.extensionManager.lookup(uuid);
        const overlay = ext?.stateObj?._features?.get('magic-pointer')?._overlay;
        const windows = overlay?._assistantWindows;
        const monitor = overlay?._monitor ?? Main.layoutManager.primaryMonitor;
        const area = monitor && global.workspace_manager.get_active_workspace().get_work_area_for_monitor(monitor.index);
        return {time: now(), state: ext?.state, extensionError: ext?.error,
            available: Boolean(overlay), desktop: !Main.layoutManager._startingUp && !Main.overview.visible,
            scale: overlay?._scale, monitor: monitor?.index, area: area && rect(area),
            monitors: Main.layoutManager.monitors.map(item => ({index: item.index,
                area: rect(global.workspace_manager.get_active_workspace().get_work_area_for_monitor(item.index))})),
            focus: windowId(global.display.focus_window),
            windows: global.display.list_all_windows().map(facts),
            providers: [...windows?._chromiumWindows ?? []].map(([provider, entry]) =>
                ({provider, window: windowId(entry.window), placement: entry.placement})),
            choice: overlay?._settings.get_string('magic-pointer-web-engine'),
            engine: (windows?._helpers.get('chromium') ?? windows?._helpers.get('webkit'))?.engine,
            chromiumUnavailable: Boolean(windows?._chromiumUnavailable),
            chromiumStartFailures: windows?._chromiumStartFailures ?? 0,
            lines: this._lines, spawns: this._spawns, moves: this._moves, created: this._created,
            maps: this._maps, frames: this._frames, visibleMoves: this._visibleMoves,
            helpers: this._helpers.map(({id, helper, processPid}) => ({id, processPid, engine: helper.engine,
                pid: helper.pid, stopped: Boolean(helper.stopped), exited: Boolean(helper.exited),
                requests: [...helper.requests].map(([handoff, pending]) =>
                    ({handoff, provider: pending.request.provider, retried: pending.retried}))})),
            launches: this._launches.map(({request, ...entry}) =>
                ({...entry, handoff: request.handoff, placement: request.placement})),
            notifications: Main.messageTray.getSources().flatMap(source => source.notifications.map(notification =>
                ({title: notification.title, body: notification.body})))};
    }

    _command(command, reply) {
        if (command.action === 'status') {
            if (Main.extensionManager.lookup(uuid)?.stateObj?._features?.has('magic-pointer'))
                this._overlay();
            reply(this._snapshot());
        } else if (command.action === 'provider-apps') {
            const apps = Shell.AppSystem.get_default();
            const tracker = Shell.WindowTracker.get_default();
            const windows = global.display.list_all_windows();
            reply({entries: command.classes.map(wmClass => apps.lookup_startup_wmclass(wmClass)?.get_id()),
                windows: command.windows.map(id => {
                    const window = windows.find(item => windowId(item) === id);
                    return window ? tracker.get_window_app(window)?.get_id() : null;
                })});
        } else if (command.action === 'configure') {
            const overlay = this._overlay();
            const windows = overlay._assistantWindows;
            for (const helper of windows._helpers.values())
                windows._stopWebHelper(helper);
            windows._chromiumUnavailable = false;
            windows._chromiumStartFailures = 0;
            windows._webUnavailable = false;
            this._fixture = command.fixture ?? {};
            // This is Andromeda's own Gio.Settings, backed by the scratch keyfile.
            overlay._settings.set_string('magic-pointer-web-engine', command.engine ?? 'auto');
            reply({configured: true});
        } else if (command.action === 'monitor') {
            const monitor = Main.layoutManager.monitors.find(item => item.index === command.monitor);
            if (!monitor)
                throw new Error(`Missing monitor ${command.monitor}`);
            this._overlay()._monitor = {...monitor};
            reply(this._snapshot());
        } else if (command.action === 'launch') {
            const overlay = this._overlay();
            const image = `${this._cache}/selection-${this._launches.length + 1}.png`;
            GLib.file_set_contents(image, GLib.base64_decode(command.png));
            const request = {provider: command.provider, url: command.url, text: command.text, images: [image]};
            const entry = {id: this._launches.length + 1, time: now(), complete: false, request};
            this._launches.push(entry);
            overlay._launchWeb(request).then(() => { entry.complete = true; }, error => {
                entry.error = error.stack ?? error.message;
            });
            reply({launch: entry.id, time: entry.time, image});
        } else if (command.action === 'adjust') {
            const window = global.display.list_all_windows().find(item => windowId(item) === command.window);
            if (!window)
                throw new Error(`Missing window ${command.window}`);
            if (command.rect) {
                const {x, y, width, height} = command.rect;
                window.move_resize_frame(false, x, y, width, height);
            }
            if (command.minimize)
                window.minimize();
            reply({adjusted: true});
        } else if (command.action === 'close-window') {
            const window = global.display.list_all_windows().find(item => windowId(item) === command.window);
            if (!window)
                throw new Error(`Missing window ${command.window}`);
            window.delete(global.get_current_time());
            reply({closed: true});
        } else if (command.action === 'clipboard-image') {
            St.Clipboard.get_default().get_content(St.ClipboardType.CLIPBOARD, 'image/png', (_clipboard, bytes) =>
                reply({image: bytes ? GLib.base64_encode(bytes.get_data?.() ?? bytes) : null}));
        } else if (command.action === 'clipboard') {
            St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, command.text);
            reply({copied: true});
        } else if (command.action === 'disable') {
            // Spec 77 Rev 2 refuses disableExtension for Andromeda; write the keys as stock does.
            const enabled = global.settings.get_strv('enabled-extensions').filter(item => item !== uuid);
            global.settings.set_strv('enabled-extensions', enabled);
            const disabled = global.settings.get_strv('disabled-extensions');
            if (!disabled.includes(uuid))
                global.settings.set_strv('disabled-extensions', [...disabled, uuid]);
            reply({requested: true});
        } else if (command.action === 'enable') {
            reply({requested: Main.extensionManager.enableExtension(uuid)});
        } else if (command.action === 'quit') {
            reply({quitting: true});
            global.context.terminate();
        } else {
            throw new Error(`Unknown command ${command.action}`);
        }
    }

    disable() {
        if (this._source)
            GLib.source_remove(this._source);
        this._source = 0;
        global.display.disconnectObject(this);
        global.window_manager.disconnect(this._mapId);
        global.stage.disconnect(this._paint);
        for (const window of this._frameWindows.keys())
            window.disconnectObject(this);
        this._frameWindows.clear();
        Main.layoutManager.disconnectObject(this);
        for (const [name, original] of this._moveMethods)
            Meta.Window.prototype[name] = original;
        for (const {windows, read, spawn, findBrowser, input, finish} of this._hooks) {
            if (windows) {
                windows._readWebHelper = read;
                windows._spawnWebHelper = spawn;
                windows._entries._findBrowser = findBrowser;
            } else {
                input.read_line_finish_utf8 = finish;
            }
        }
    }
}
DRIVER
cat > "$mp_shell_tmp/config/glib-2.0/settings/keyfile" <<'KF'
[org/gnome/shell]
# Driver first: disabling Andromeda must not rebase the command channel.
enabled-extensions=['mp-chromium-shell-test@andromeda', 'andromeda@kent']
welcome-dialog-last-shown-version='999'
[org/gnome/desktop/screensaver]
lock-enabled=false
[org/gnome/shell/extensions/andromeda]
setup-stage='finished'
magic-pointer-enabled=true
magic-pointer-setup-done=true
magic-pointer-wiggle=false
magic-pointer-vision-device='off'
magic-pointer-web-engine='auto'
KF
# Shell uses a private bus and runtime dir. Pass the host values separately for flatpak run.
env -i PATH=/usr/bin:/bin LANG=C.UTF-8 USER="${USER:-probe}" HOME="$mp_shell_tmp" \
    XDG_RUNTIME_DIR="$mp_shell_tmp/runtime" XDG_CONFIG_HOME="$mp_shell_tmp/config" \
    XDG_DATA_HOME="$mp_shell_tmp/data" XDG_CACHE_HOME="$mp_shell_tmp/cache" \
    GSETTINGS_BACKEND=keyfile GDK_BACKEND=wayland WAYLAND_DISPLAY=wl-mp-chromium-test \
    ANDROMEDA_UNINSTALL_FAKE=1 \
    ANDROMEDA_MAGIC_POINTER_WEB_TEST=local-fixtures \
    "${mp_shell_flatpak_env[@]}" \
    timeout --kill-after=10 390 dbus-run-session -- python3 -I - "$mp_shell_repo" "$mp_shell_tmp" <<'PY'
import base64
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import math
import os
from pathlib import Path
import re
import shutil
import signal
import struct
import subprocess
import sys
import threading
import time
from urllib.parse import parse_qs, urlsplit
import zlib

repo, scratch = map(Path, sys.argv[1:])
started = time.monotonic()
deadline = started + 340
gjs = shutil.which('gjs')
assert gjs, 'gjs is required'
gnome_shell = shutil.which('gnome-shell')
assert gnome_shell, 'gnome-shell is required'
(scratch / 'bin/gjs').symlink_to(gjs)
flatpak_dir = os.environ.get('FLATPAK_USER_DIR')
shell_env = dict(os.environ)
chromium_id = 'org.chromium.Chromium'
if flatpak_dir:
    compatibility = (repo / 'lib/compatibility.js').read_text()
    browser_list = re.search(r'^const BROWSERS = \[(.*?)^\];', compatibility, re.M | re.S)
    assert browser_list, 'Could not find BROWSERS in lib/compatibility.js'
    native_browsers = set(re.findall(r"^\s*\['([^']+)',", browser_list[1], re.M))
    assert native_browsers, 'Could not read native browser commands from lib/compatibility.js'
    programs = scratch / 'flatpak-bin'
    programs.mkdir()
    # Keep Shell dependencies such as bwrap and desktop entry commands such as xdg-open.
    linked = set()
    for directory in os.get_exec_path():
        directory = Path(directory).absolute()
        if not directory.is_dir():
            continue
        for executable in directory.iterdir():
            name = executable.name
            if name in native_browsers or name in linked:
                continue
            if executable.is_file() and os.access(executable, os.X_OK):
                (programs / name).symlink_to(executable)
                linked.add(name)
    shell_env['PATH'] = str(programs)
    applications = scratch / 'data/applications'
    applications.mkdir()
    (applications / f'{chromium_id}.desktop').write_text(
        f'[Desktop Entry]\nType=Application\nName=Chromium\nExec=flatpak run {chromium_id} %u\n'
        'MimeType=x-scheme-handler/https;\n')
    (scratch / 'config/mimeapps.list').write_text(
        f'[Default Applications]\nx-scheme-handler/https={chromium_id}.desktop;\n')
discovery = scratch / 'browser.js'
discovery.write_text(f"import {{findChromiumBrowser}} from {json.dumps((repo / 'lib/chromiumBrowser.js').as_uri())};\n"
                     "print(JSON.stringify(findChromiumBrowser()));\n")
browser = json.loads(subprocess.check_output([gjs, '-m', str(discovery)], env=shell_env, text=True, timeout=10))
if flatpak_dir:
    launcher = Path(flatpak_dir) / 'exports/bin' / chromium_id
    assert browser and browser.get('flatpak') == chromium_id and Path(browser['executable']) == launcher, browser
    print(f'PASS discovery picked {launcher} with no native browser on PATH', flush=True)
if not browser:
    print('SKIP: no supported Chromium browser is installed', flush=True)
    sys.exit(77)
profile = scratch / 'data/andromeda/web-chromium' / Path(browser['executable']).name
if 'brave-origin' in Path(browser['executable']).name or 'brave origin' in browser['name'].lower():
    profile.mkdir(mode=0o700, parents=True)
    # Only this disposable profile accepts Brave Origin's free-tier choice.
    (profile / 'Local State').write_text(json.dumps({'brave': {'origin': {'free_tier_accepted': True}}}))

page = r'''<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; connect-src 'self'; img-src blob:; style-src 'unsafe-inline'">
<style>form {width:480px;padding:16px} textarea {width:450px;height:100px} img {width:40px;height:40px}</style>
<form><textarea aria-label="Message"></textarea><div id="previews"></div>
<button type="button" aria-label="Send message" disabled>Send</button></form>
<script>
const query = new URLSearchParams(location.search), tag = query.get('tag'), mode = query.get('mode');
document.title = `MP fixture ${query.get('provider')} ${tag}`;
const documentId = Math.random().toString(36);
const report = value => fetch('/report', {method:'POST', keepalive:true,
    body:JSON.stringify({tag, documentId, time:performance.now(), ...value})});
const form = document.querySelector('form'), editor = document.querySelector('textarea');
const button = document.querySelector('button'), files = [], events = [];
const moving = mode === 'move' || mode === 'move-retry';
const guarded = ['drawer-resize', 'drawer-open', 'covered-centre', 'slow-attachment'].includes(mode);
const escapes = [];
if (mode === 'slow-attachment' || mode === 'slow-retry') {
    const queue = [];
    queue.push = function (message) {
        if (message.stage === 'paste')
            report({kind:'paste-queued', retry:message.retry ?? 0});
        return Array.prototype.push.call(this, message);
    };
    window.__andromedaHandoffQueue = queue;
}
let backdrop = null, cover = null, wasWide = window.innerWidth >= 700;
const showBackdrop = reason => {
    if (backdrop)
        return;
    backdrop = document.createElement('div');
    backdrop.style.cssText = 'position:fixed;inset:0;z-index:100;background:rgba(0,0,0,.2)';
    document.body.append(backdrop);
    report({kind:'backdrop', reason, innerWidth:window.innerWidth});
};
if (guarded) {
    for (const type of ['keydown', 'keyup']) {
        document.addEventListener(type, event => {
            if (event.key !== 'Escape')
                return;
            escapes.push({type, key:event.key, code:event.code, keyCode:event.keyCode, trusted:event.isTrusted});
            report({kind:'escape', ...escapes[escapes.length - 1]});
            if (type === 'keydown' && backdrop) {
                window.setTimeout(() => {
                    backdrop.remove();
                    backdrop = null;
                    report({kind:'backdrop-closed'});
                }, 500);
            }
        });
    }
}
if (mode === 'drawer-resize') {
    window.addEventListener('resize', () => {
        if (window.innerWidth < 700 && wasWide)
            showBackdrop('resize');
        wasWide ||= window.innerWidth >= 700;
        report({kind:'viewport', innerWidth:window.innerWidth});
    });
} else if (mode === 'drawer-open') {
    editor.addEventListener('focus', () => window.setTimeout(() => showBackdrop('fixture'), 100), {once:true});
} else if (mode === 'covered-centre') {
    cover = document.createElement('div');
    cover.style.cssText = 'position:fixed;width:48px;height:48px;z-index:100;background:gray';
    document.body.append(cover);
    const placeCover = () => {
        const rect = form.getBoundingClientRect();
        cover.style.left = `${rect.left + rect.width / 2 - 24}px`;
        cover.style.top = `${rect.top + rect.height / 2 - 24}px`;
    };
    placeCover();
    window.addEventListener('resize', placeCover);
}
if (moving) {
    form.style.cssText = 'position:fixed;left:240px;top:80px;width:280px';
    editor.style.width = '250px';
    editor.addEventListener('focus', () => window.setTimeout(() => {
        const before = form.getBoundingClientRect();
        form.style.left = '16px';
        form.style.top = 'calc(100% - 220px)';
        const after = form.getBoundingClientRect();
        report({kind:'moved', before:{x:before.x, y:before.y}, after:{x:after.x, y:after.y}});
    }, 100), {once:true});
}
if (mode === 'page-error')
    document.execCommand = () => { throw new Error(`Private fixture error: ${tag}`); };
const dropTarget = moving || guarded ? document : form;
dropTarget.addEventListener('dragenter', event => event.preventDefault());
dropTarget.addEventListener('dragover', event => event.preventDefault());
dropTarget.addEventListener('drop', event => {
    event.preventDefault();
    events.push({trusted:event.isTrusted, count:event.dataTransfer.files.length});
    report({kind:'drop', events:[...events]});
    if (mode === 'none')
        return;
    if (mode === 'slow-retry' && event.isTrusted && events.filter(item => item.trusted).length === 1)
        return;
    if (guarded) {
        const rect = form.getBoundingClientRect();
        const centre = {x:rect.left + rect.width / 2, y:rect.top + rect.height / 2};
        const hit = document.elementFromPoint(event.clientX, event.clientY);
        const accepted = event.isTrusted && event.clientX >= rect.left && event.clientX < rect.right &&
            event.clientY >= rect.top && event.clientY < rect.bottom && hit && form.contains(hit);
        report({kind:'drop-point', x:event.clientX, y:event.clientY, centre,
            centreCovered:cover !== null && document.elementFromPoint(centre.x, centre.y) === cover,
            accepted:Boolean(accepted)});
        if (!accepted)
            return;
    }
    if (moving) {
        const rect = form.getBoundingClientRect();
        if (event.clientX < rect.left || event.clientX >= rect.right ||
            event.clientY < rect.top || event.clientY >= rect.bottom)
            return;
        if (mode === 'move-retry' && event.isTrusted && events.filter(item => item.trusted).length === 1)
            return;
    }
    const droppedFiles = [...event.dataTransfer.files];
    const attach = () => {
        for (const file of droppedFiles) {
            files.push(file);
            const image = document.createElement('img');
            image.src = URL.createObjectURL(file);
            document.querySelector('#previews').append(image);
        }
        button.disabled = files.length !== 1;
        report({kind:'attached', count:files.length});
    };
    if (mode === 'slow-attachment' && events.length === 1) {
        // Keep the retry busy closing a drawer while the first preview arrives.
        // It must recheck the count after Escape before dispatching another drop.
        showBackdrop('slow-attachment');
        window.setTimeout(attach, 1600);
    } else {
        attach();
    }
});
button.addEventListener('click', async () => {
    const contents = [];
    for (const file of files) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        contents.push(btoa(String.fromCharCode(...bytes)));
    }
    report({kind:'send', text:editor.value, files:contents, events, escapes, webdriver:navigator.webdriver});
});
report({kind:'loaded', innerWidth:window.innerWidth, webdriver:navigator.webdriver});
</script>'''
startup_page = r'''<!doctype html><title>Browser startup fixture</title><script>
const report = kind => fetch('/report', {method:'POST', body:JSON.stringify({kind, tag:'startup'})});
report('startup');
const timer = setInterval(async () => {
    if (!(await (await fetch('/startup-state')).json()).close)
        return;
    clearInterval(timer);
    await report('startup-closing');
    window.close();
}, 200);
</script>'''
# Hold the untitled provider page until CDP has attached. That ensures the host
# change belongs to a recorded target, rather than to initial page discovery.
signin_redirect_page = r'''<!doctype html><script>
setInterval(async () => {
    if (!(await (await fetch('/signin-state')).json()).enter)
        return;
    const destination = new URL(location.href);
    destination.hostname = 'localhost';
    destination.pathname = '/signin';
    location.replace(destination.href);
}, 100);
</script>'''
signin_page = r'''<!doctype html><title>Sign in fixture</title><script>
fetch('/report', {method:'POST', body:JSON.stringify({kind:'signin', tag:'signin'})});
setInterval(async () => {
    if (!(await (await fetch('/signin-state')).json()).leave)
        return;
    const destination = new URL(location.href);
    destination.hostname = '127.0.0.1';
    destination.pathname = '/fixture';
    destination.searchParams.set('mode', 'accept');
    location.replace(destination.href);
}, 100);
</script>'''
reports = []
close_startup = threading.Event()
startup_closed = threading.Event()
redirect_startup = threading.Event()
signin_enter = threading.Event()
signin_leave = threading.Event()
startup_destination = ''


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_GET(self):
        path = urlsplit(self.path).path
        query = parse_qs(urlsplit(self.path).query)
        if path == '/startup' and redirect_startup.is_set() and startup_closed.is_set():
            self.send_response(302)
            self.send_header('Location', startup_destination)
            self.send_header('Content-Length', '0')
            self.end_headers()
            return
        body = (json.dumps({'close': close_startup.is_set()}) if path == '/startup-state' else
                json.dumps({'enter': signin_enter.is_set(), 'leave': signin_leave.is_set()}) if path == '/signin-state' else
                startup_page if path == '/startup' else
                signin_page if path == '/signin' else
                signin_redirect_page if path == '/fixture' and query.get('mode') == ['signin'] else page).encode()
        self.send_response(200)
        self.send_header('Content-Type', 'application/json' if path in ('/startup-state', '/signin-state') else 'text/html; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        report = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        reports.append(report)
        if report.get('kind') == 'startup-closing':
            startup_closed.set()
        self.send_response(204)
        self.end_headers()


def chunk(kind, contents):
    return struct.pack('>I', len(contents)) + kind + contents + struct.pack('>I', zlib.crc32(kind + contents))


def selection_png(color):
    return b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', 2, 2, 8, 2, 0, 0, 0)) + \
        chunk(b'IDAT', zlib.compress((b'\0' + color * 2) * 2)) + chunk(b'IEND', b'')


png = selection_png(b'\xff\0\0')
server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
threading.Thread(target=server.serve_forever, daemon=True).start()
base = f'http://127.0.0.1:{server.server_port}'
shell = None
log = (scratch / 'shell.log').open('w+')
seq = 0
snapshot = {}
owned = set()
roots = set()
browser_roots = set()
browser_signals = []
remembered = set()
orphan_process = None


def processes():
    result = {}
    for entry in Path('/proc').iterdir():
        if not entry.name.isdigit():
            continue
        try:
            fields = (entry / 'stat').read_text().rsplit(') ', 1)[1].split()
            result[int(entry.name)] = (int(fields[1]), int(fields[19]), fields[0])
        except (FileNotFoundError, ProcessLookupError, PermissionError):
            pass
    return result


def track():
    table = processes()
    # Keep following children that outlive/reparent away from the browser root.
    descendants = {pid for pid, birth in roots | owned if pid in table and table[pid][1] == birth}
    while True:
        children = {pid for pid, (parent, _, _) in table.items() if parent in descendants}
        if children <= descendants:
            break
        descendants |= children
    owned.update((pid, table[pid][1]) for pid in descendants)
    return table


def alive(identity, table):
    pid, birth = identity
    return pid in table and table[pid][1] == birth and table[pid][2] != 'Z'


def remember_pid(pid, key, table):
    # Helper ids restart when the extension is re-enabled, so keys include the pid.
    # Historical helper facts remain in snapshots. Never adopt a recycled PID
    # when reading them again after its original process has already exited.
    if key not in remembered:
        remembered.add(key)
        if pid in table:
            roots.add((pid, table[pid][1]))
            if key[0] in ('browser', 'orphan'):
                browser_roots.add((pid, table[pid][1]))


def has_profile(cmdline):
    # Match an argv element, or Chromium's single rewritten, space-joined title.
    args = [arg for arg in cmdline.split(b'\0') if arg]
    argument = os.fsencode(f'--user-data-dir={profile}')
    return argument in args or len(args) == 1 and b' ' + argument + b' ' in b' ' + args[0] + b' '


def signal_browser(pid, signum):
    table = track()
    if pid not in table or table[pid][2] == 'Z':
        raise ProcessLookupError(pid)
    identity = (pid, table[pid][1])
    assert identity in browser_roots and alive(identity, table), (pid, browser_roots)
    try:
        cmdline = Path(f'/proc/{pid}/cmdline').read_bytes()
    except FileNotFoundError as error:
        raise ProcessLookupError(pid) from error
    assert has_profile(cmdline), f'Refusing to signal browser {pid} without the exact scratch profile'
    browser_signals.append((pid, signum, cmdline))
    os.kill(pid, signum)


def command(action, timeout=5, **values):
    global seq
    assert time.monotonic() < deadline, 'Test exceeded its 325 s work budget'
    assert shell.poll() is None, f'Shell exited: {shell.returncode}'
    seq += 1
    temporary = scratch / 'cache/command.tmp'
    temporary.write_text(json.dumps(dict(seq=seq, action=action, **values)))
    temporary.replace(scratch / 'cache/command.json')
    expires = min(deadline, time.monotonic() + timeout)
    while time.monotonic() < expires:
        try:
            response = json.loads((scratch / 'cache/response.json').read_text())
            if response['seq'] == seq:
                assert 'error' not in response, response
                return response
        except FileNotFoundError:
            pass
        assert shell.poll() is None, f'Shell exited: {shell.returncode}'
        track()
        time.sleep(.025)
    raise AssertionError(f'Command timed out: {action}')


def status():
    global snapshot
    snapshot = command('status')
    table = processes()
    for helper in snapshot['helpers']:
        remember_pid(helper['processPid'], ('helper', helper['id'], helper['processPid']), table)
    for line in snapshot['lines']:
        if line['message'].get('engine') == 'chromium':
            remember_pid(line['message']['pid'], ('browser', line['helper'], line['message']['pid']), table)
        elif line['message'].get('stage') == 'orphan':
            remember_pid(line['message']['pid'], ('orphan', line['helper'], line['message']['pid']), table)
    track()
    assert not any(entry.get('error') for entry in snapshot['launches']), snapshot['launches']
    return snapshot


# GJS console is read-only, so Shell warnings are read back from the Shell's own log.
def shell_log_lines():
    return (scratch / 'shell.log').read_text(errors='replace').splitlines()

def failure_logs(lines):
    return [line[line.index('Glint: '):] for line in lines if 'hand-off failed:' in line]

def until(predicate, timeout=25, description='condition'):
    expires = min(deadline, time.monotonic() + timeout)
    while time.monotonic() < expires:
        value = predicate(status())
        if value:
            return value
        time.sleep(.075)
    raise AssertionError(f'Timed out waiting for {description}')


def messages(state, helper=None):
    return [line['message'] for line in state['lines'] if helper is None or line['helper'] == helper]


def attachment_notifications(state):
    return [notification for notification in state['notifications'] if
            notification['title'] == 'Glint' and "Couldn't attach" in (notification.get('body') or '')]


def has_script(argv, name):
    # Shell may retain the XDG extension symlink in Extension.path.
    return any(Path(os.fsdecode(arg)).resolve() == repo / name for arg in argv if arg)


def provider_window(state, provider):
    window_id = next((entry['window'] for entry in state['providers'] if entry['provider'] == provider), None)
    return next((window for window in state['windows'] if window['id'] == window_id), None)


def near(actual, expected):
    return all(abs(actual[key] - expected[key]) <= 2 for key in ('x', 'y', 'width', 'height'))


def expected_rect(state):
    area, scale = state['area'], state['scale']
    margin = 16 * scale
    ratio = min(scale, area['height'] * .9 / 845, (area['width'] - 2 * margin) / 640)
    # JS Math.round rounds a half toward +infinity.
    rounded = lambda value: math.floor(value + .5)
    width, height = rounded(640 * ratio), rounded(845 * ratio)
    return dict(x=rounded(area['x'] + area['width'] - width - margin),
                y=rounded(area['y'] + area['height'] - height - margin), width=width, height=height)


def launch(tag, provider='gemini', mode='accept', image_png=png):
    before = status()
    path = f'/fixture/{provider}' if flatpak_dir else '/fixture'
    response = command('launch', provider=provider, url=f'{base}{path}?provider={provider}&tag={tag}&mode={mode}',
                       text=f'Question for {tag}', png=base64.b64encode(image_png).decode())
    return dict(tag=tag, provider=provider, png=image_png, before=before, **response)


def placement_rect(state, request):
    # The Shell captures the placement when the hand-off is queued (overlay monitor at send time).
    entry = next(entry for entry in state['launches'] if entry['id'] == request['launch'])
    placement = entry.get('placement')
    return {key: placement[key] for key in ('x', 'y', 'width', 'height')} if placement else expected_rect(state)


def assert_first_placement(window, request):
    first, = [frame for frame in snapshot['frames'] if frame['id'] == window['id']]
    mapped = next(frame for frame in snapshot['maps'] if frame['id'] == window['id'])
    expected = placement_rect(snapshot, request)
    exact = lambda frame: all(abs(frame['rect'][key] - expected[key]) <= 1 for key in expected)
    assert exact(first), (first, expected)
    assert exact(mapped) or mapped['opacity'] == 0, (mapped, first)
    geometry = [move for move in snapshot['moves'] if move['id'] == window['id'] and
                move['method'] == 'move_resize_frame']
    assert len(geometry) == 1 and geometry[0]['time'] <= first['time'], geometry
    assert not any(move['id'] == window['id'] and move['time'] > first['time']
                   for move in snapshot['moves']), snapshot['moves']
    assert not any(move['id'] == window['id'] for move in snapshot['visibleMoves']), snapshot['visibleMoves']
    return first


def handoff_id(state, request):
    return next(entry for entry in state['launches'] if entry['id'] == request['launch']).get('handoff')


def request_stage(state, request, name):
    new_lines = state['lines'][len(request['before']['lines']):]
    # The shell id survives a retry, including two sends to the same provider.
    handoff = handoff_id(state, request)
    start = next((line for line in reversed(new_lines) if line['message'].get('stage') == 'request' and
                  line['message'].get('handoff') == handoff), None)
    return start and next((line['message'] for line in new_lines if line['helper'] == start['helper'] and
                          line['message'].get('handoff') == handoff and
                          line['message'].get('stage') == name), None)


def sent(request, timeout=30, trusted_drops=1):
    tag, provider = request['tag'], request['provider']
    until(lambda state: request_stage(state, request, 'sent') and
          any(report.get('tag') == tag and report['kind'] == 'send' for report in reports),
          timeout=timeout, description=f'{tag}: sent and HTTP receipt')
    assert not request_stage(snapshot, request, 'failed'), messages(snapshot)
    receipts = [report for report in reports if report.get('tag') == tag and report['kind'] == 'send']
    receipt, = receipts
    assert receipt['events'] == [dict(trusted=True, count=1)] * trusted_drops, receipt
    assert receipt['text'] == f'Question for {tag}' and receipt['webdriver'] is False, receipt
    assert len(receipt['files']) == 1 and hashlib.sha256(base64.b64decode(receipt['files'][0])).digest() == \
        hashlib.sha256(request['png']).digest(), receipt
    assert request_stage(snapshot, request, 'sent')['attached'] == 1, messages(snapshot)
    until(lambda state: provider_window(state, provider), description=f'{provider}: remembered Meta.Window')
    return receipt, provider_window(snapshot, provider)


def placed(request, trusted_drops=1):
    receipt, window = sent(request, trusted_drops=trusted_drops)
    until(lambda state: (candidate := provider_window(state, request['provider'])) and
          near(candidate['rect'], placement_rect(state, request)) and state['focus'] == candidate['id'],
          timeout=5, description=f"{request['tag']}: bottom-right placement and focus")
    window = provider_window(snapshot, request['provider'])
    ready = next(message for message in reversed(messages(snapshot)) if message.get('engine') == 'chromium')
    assert window['pid'] == ready['pid'] and window['transient'] is None and not window['minimized'], (window, ready)
    assert any(entry['id'] == window['id'] and entry['time'] >= request['time'] for entry in snapshot['created']), window
    until(lambda state: any(frame['id'] == window['id'] for frame in state['frames']),
          description='first visible browser frame')
    assert_first_placement(window, request)
    print(f"  window={json.dumps(window)} area={snapshot['area']} scale={snapshot['scale']}", flush=True)
    return receipt, window


def wait_dead(identities, expires):
    while True:
        table = track()
        identities.update(owned)
        survivors = [identity for identity in identities if alive(identity, table)]
        if not survivors:
            return
        if time.monotonic() >= expires:
            raise AssertionError(f'Processes survived five seconds: {survivors}')
        time.sleep(.05)


def configure(**values):
    track()
    previous = set(owned)
    command('configure', **values)
    wait_dead(previous, time.monotonic() + 5)


def stop_shell():
    if shell is None or shell.poll() is not None:
        return
    command('disable')
    until(lambda state: state['state'] == 2 and not state['available'], timeout=5, description='final disable')
    command('quit')
    shell.wait(timeout=5)


def interrupted(signum, _frame):
    raise SystemExit(f'Interrupted by signal {signum}')

flatpak_providers = (('gemini', 'Gemini', 'gemini.google.com__app'),
                     ('chatgpt', 'ChatGPT', 'chatgpt.com__'),
                     ('claude', 'Claude', 'claude.ai__new'))
flatpak_ids = [f'{chromium_id}.AndromedaGlint.{name}.desktop' for _, name, _ in flatpak_providers]
fixture_classes = [f'chrome-127.0.0.1__fixture_{provider}-Default' for provider, _, _ in flatpak_providers]


def prepare_flatpak_entries():
    applications = scratch / 'data/applications'
    entries = [applications / desktop_id for desktop_id in flatpak_ids]
    until(lambda _state: all(entry.is_file() for entry in entries), description='generated Flatpak provider entries')
    for entry, (_, _, app_name), fixture_class in zip(entries, flatpak_providers, fixture_classes):
        contents = entry.read_text()
        wm_class = f'StartupWMClass=chrome-{app_name}-Default'
        assert wm_class in contents.splitlines(), (entry, contents)
        # Point the generated entries at the local app windows for this probe.
        temporary = entry.with_suffix('.tmp')
        temporary.write_text(contents.replace(wm_class, f'StartupWMClass={fixture_class}'))
        temporary.replace(entry)

    last_entries = None

    def loopback_entries_indexed(_state):
        nonlocal last_entries
        last_entries = command('provider-apps', classes=fixture_classes, windows=[])['entries']
        return last_entries == flatpak_ids

    # Shell rebuilds the index asynchronously before emitting installed-changed.
    try:
        until(loopback_entries_indexed, description='Shell has indexed the loopback StartupWMClass values')
    except AssertionError:
        print(f'Last provider entries for {fixture_classes} were {last_entries!r}, expected {flatpak_ids}',
              file=sys.stderr, flush=True)
        print(f'Directory listing for {applications} is {sorted(entry.name for entry in applications.iterdir())}',
              file=sys.stderr, flush=True)
        raise


def flatpak_gates(gemini, chatgpt):
    claude_request = launch('third-provider', provider='claude')
    _, claude = placed(claude_request)
    ready, = [message for message in messages(snapshot) if message.get('engine') == 'chromium']
    assert ready.get('flatpak') == chromium_id, ready
    windows = [gemini, chatgpt, claude]
    assert all(window['pid'] == ready['pid'] for window in windows), (windows, ready)
    print(f"G1 PASS: each Flatpak window has the ready host PID {ready['pid']}", flush=True)
    for provider in ('chatgpt', 'claude'):
        fallback = any(message.get('stage') == 'fallback-window' and message.get('provider') == provider
                       for message in messages(snapshot))
        print(f"G2 {provider}: {'Target.createTarget fallback' if fallback else '--app relaunch'}", flush=True)
    apps = command('provider-apps', classes=fixture_classes, windows=[window['id'] for window in windows])
    assert apps['windows'] == flatpak_ids, f"G3: expected {flatpak_ids}, got {apps['windows']}; windows={windows}"
    print(f"G3 PASS: each Flatpak window resolves to its own Shell app ({', '.join(apps['windows'])})", flush=True)


def launch_cases():
    first = launch('first')
    first_receipt, first_window = placed(first)
    placement = next(entry for entry in snapshot['providers'] if entry['window'] == first_window['id'])
    assert placement['placement'] == 'title', placement
    assert snapshot['choice'] == 'auto' and snapshot['engine'] == 'chromium' and not snapshot['chromiumUnavailable'], snapshot
    ready = next(message for message in messages(snapshot) if message.get('engine') == 'chromium')
    assert len([window for window in snapshot['windows'] if window['pid'] == ready['pid'] and
                window['transient'] is None]) == 1, snapshot['windows']
    # Chromium rewrites its process title, so cmdline can be one space-joined string.
    browser_argv = Path(f"/proc/{ready['pid']}/cmdline").read_bytes().replace(b'\0', b' ').split()
    assert not any(b'--headless' in arg for arg in browser_argv), browser_argv
    assert b'--ozone-platform=wayland' in browser_argv, browser_argv
    assert b'--test-type' in browser_argv, browser_argv
    loaded = [report for report in reports if report.get('tag') == first['tag'] and report['kind'] == 'loaded']
    assert loaded and all(report['webdriver'] is False for report in loaded), loaded
    print(f"PASS 1 auto uses Chromium ({ready['browser']}, pid {ready['pid']}): title placement within 1 s and 2 px, trusted PNG, text, sent", flush=True)

    # A different rect makes an accidental second placement observable; minimization
    # also verifies that the reuse path explicitly restores and activates the window.
    custom = dict(x=snapshot['area']['x'] + 70, y=snapshot['area']['y'] + 40, width=710, height=720)
    command('adjust', window=first_window['id'], rect=custom)
    until(lambda state: near(provider_window(state, 'gemini')['rect'], custom), timeout=5)
    kept_rect = provider_window(snapshot, 'gemini')['rect']
    command('adjust', window=first_window['id'], minimize=True)
    until(lambda state: provider_window(state, 'gemini')['minimized'], timeout=3)
    second = launch('second')
    second_receipt, second_window = sent(second)
    until(lambda state: state['focus'] == first_window['id'] and not provider_window(state, 'gemini')['minimized'], timeout=5)
    second_window = provider_window(snapshot, 'gemini')
    assert second_window['id'] == first_window['id'] and near(second_window['rect'], kept_rect), second_window
    assert snapshot['created'] == second['before']['created'], 'Same-provider hand-off created a window'
    assert request_stage(snapshot, first, 'request')['target'] == request_stage(snapshot, second, 'request')['target']
    assert first_receipt['documentId'] != second_receipt['documentId'], 'Reuse must navigate the same page'
    assert not any(move['id'] == first_window['id'] and move['time'] >= second['time'] for move in snapshot['moves'])
    print('PASS 2 same provider reuses, unminimizes and focuses its window, preserving the custom rect', flush=True)

    third = launch('second-provider', provider='chatgpt')
    _, third_window = placed(third)
    assert third_window['id'] != first_window['id'] and len(snapshot['providers']) == 2, snapshot['providers']
    assert len([window for window in snapshot['windows'] if window['pid'] == third_window['pid'] and
                window['transient'] is None]) == 2, snapshot['windows']
    assert request_stage(snapshot, third, 'request')['target'] != request_stage(snapshot, first, 'request')['target']
    fallback = any(message.get('stage') == 'fallback-window' and message.get('provider') == 'chatgpt'
                   for message in messages(snapshot))
    print(f"PASS 3 second provider opens and places a new {'DevTools fallback' if fallback else 'app'} window; "
          f"wm_class={third_window['wm_class']!r} title={third_window['title']!r}", flush=True)
    return first_window, third_window


def native_cases():
    global startup_destination, orphan_process
    startup_destination = f'{base}/fixture?provider=gemini&tag=after-startup&mode=accept'
    redirect_startup.set()
    configure(fixture=dict(startupUrl=f'{base}/startup'))
    startup = launch('after-startup')
    until(lambda state: any(report['kind'] == 'startup' for report in reports) and
          any(window['title'] == 'Browser startup fixture' for window in state['windows']),
          description='startup fixture window')
    startup_window, = [window for window in snapshot['windows'] if window['title'] == 'Browser startup fixture']
    until(lambda state: any(frame['id'] == startup_window['id'] for frame in state['frames']),
          description='startup first visible frame before CDP page')
    hold_until = time.monotonic() + 11
    while time.monotonic() < hold_until:
        state = status()
        assert not state['providers'], state['providers']
        assert not any(line['message'].get('stage') in ('page', 'request', 'failed', 'sent')
                       for line in state['lines'][len(startup['before']['lines']):]), state['lines']
        assert_first_placement(startup_window, startup)
        time.sleep(.15)
    close_startup.set()
    placed(startup)
    assert any(report['kind'] == 'startup-closing' for report in reports), reports
    assert_first_placement(startup_window, startup)
    assert all(window['id'] != startup_window['id'] for window in snapshot['windows']), snapshot['windows']
    lines = snapshot['lines'][len(startup['before']['lines']):]
    closed, = [line for line in lines if line['message'].get('reason') == 'browser-closed']
    assert closed['message']['stage'] == 'failed' and closed['message']['image'] == startup['image'], closed
    spawns = snapshot['spawns'][len(startup['before']['spawns']):]
    assert [spawn['engine'] for spawn in spawns] == ['chromium', 'chromium'], spawns
    ready_lines = [line for line in lines if line['message'].get('engine') == 'chromium']
    assert len(ready_lines) == 2 and closed['helper'] == ready_lines[0]['helper'], lines
    assert closed['time'] <= spawns[1]['time'], (closed, spawns)
    assert sum(line['message'].get('stage') == 'page' for line in lines) == 1, lines
    assert any(line['message'].get('stage') == 'startup' and
               line['message'].get('title') == 'Browser startup fixture' for line in lines), lines
    assert attachment_notifications(snapshot) == attachment_notifications(startup['before']), snapshot['notifications']
    print('PASS 4 startup is placed from its first frame, waits beyond 10 s without another move; close retries, redirects and sends', flush=True)

    # Without a redirect, both browsers lose their only window. The second close
    # must end the retry chain and expose exactly one failure with the original PNG.
    redirect_startup.clear()
    startup_closed.clear()
    configure(fixture=dict(startupUrl=f'{base}/startup'))
    twice = launch('startup-twice')
    until(lambda state: len([line for line in state['lines'][len(twice['before']['lines']):]
                            if line['message'].get('reason') == 'browser-closed']) == 2 and
          len(attachment_notifications(state)) == len(attachment_notifications(twice['before'])) + 1 and
          state['helpers'][-1]['stopped'] and state['helpers'][-1]['exited'],
          timeout=30, description='second browser close copies selection and notifies exactly once')
    lines = snapshot['lines'][len(twice['before']['lines']):]
    failures = [line for line in lines if line['message'].get('stage') == 'failed']
    assert len(failures) == 2 and all(line['message'].get('reason') == 'browser-closed' and
                                    line['message'].get('image') == twice['image'] for line in failures), lines
    spawns = snapshot['spawns'][len(twice['before']['spawns']):]
    assert [spawn['engine'] for spawn in spawns] == ['chromium', 'chromium'], spawns
    pids = {line['message']['pid'] for line in lines if line['message'].get('engine') == 'chromium'}
    assert len(pids) == 2 and len({line['helper'] for line in failures}) == 2, lines
    startup_ids = {window['id'] for window in snapshot['created'][len(twice['before']['created']):]
                   if window['pid'] in pids}
    assert startup_ids, snapshot['created']
    for window_id in startup_ids:
        assert_first_placement(dict(id=window_id), twice)
    assert not snapshot['providers'] and not snapshot.get('engine'), snapshot
    assert not any(line['message'].get('stage') in ('page', 'sent') for line in lines), lines
    clipboard = command('clipboard-image')
    assert clipboard['image'] and base64.b64decode(clipboard['image']) == png, clipboard
    assert not any(report.get('tag') == twice['tag'] and report['kind'] == 'send' for report in reports)
    print('PASS 4b two startup closes spawn only two helpers, keep early geometry and copy the PNG with one notification', flush=True)

    for case, mode, reason in (('5', 'none', 'attachment'), ('5b', 'page-error', 'error')):
        configure()
        log_start = len(shell_log_lines())
        rejected = launch(f'rejected-{case}', mode=mode)
        failure = until(lambda state: request_stage(state, rejected, 'failed'), timeout=20,
                        description=f'{reason} failure consumed by Shell')
        assert failure['image'] == rejected['image'] and failure['reason'] == reason, failure
        until(lambda state: len(attachment_notifications(state)) == len(attachment_notifications(rejected['before'])) + 1,
              timeout=3, description="Couldn't attach notification in message tray")
        warnings = shell_log_lines()[log_start:]
        assert failure_logs(warnings) == [f'Glint: gemini hand-off failed: {reason}'], warnings
        assert all('Private fixture error:' not in warning and rejected['image'] not in warning and
                   f'Question for {rejected["tag"]}' not in warning for warning in warnings), warnings
        clipboard = command('clipboard-image')
        assert clipboard['image'] and base64.b64decode(clipboard['image']) == png, clipboard
        assert not any(report.get('tag') == rejected['tag'] and report['kind'] == 'send' for report in reports)
        assert not request_stage(snapshot, rejected, 'sent'), messages(snapshot)
        print(f'PASS {case} {reason} code and provider/code failure log; PNG copied and one notification', flush=True)

    configure(engine='webkit')
    explicit = launch('explicit-webkit')
    until(lambda state: any(line['message'].get('webkit') is True for line in
                           state['lines'][len(explicit['before']['lines']):]), timeout=15, description='WebKit ready')
    spawns = snapshot['spawns'][len(explicit['before']['spawns']):]
    assert len(spawns) == 1 and spawns[0]['engine'] == 'webkit', spawns
    assert has_script(spawns[0]['argv'], 'magic-pointer-web.js'), spawns
    assert has_script(Path(f"/proc/{spawns[0]['processPid']}/cmdline").read_bytes().split(b'\0'), 'magic-pointer-web.js')
    until(lambda state: any(frame['gtk_application_id'] == 'org.gnome.Andromeda.MagicPointer.Web'
                           for frame in state['frames'][len(explicit['before']['frames']):]),
          timeout=15, description='WebKit first visible frame')
    web_frame = next(frame for frame in snapshot['frames'][len(explicit['before']['frames']):]
                     if frame['gtk_application_id'] == 'org.gnome.Andromeda.MagicPointer.Web')
    assert_first_placement(web_frame, explicit)
    print('PASS 6a webkit setting starts magic-pointer-web.js without starting Chromium', flush=True)

    configure(engine='auto', fixture=dict(noBrowser=True))
    absent = launch('absent-browser')
    until(lambda state: state['engine'] == 'webkit' and state['chromiumUnavailable'] and
          any(line['message'].get('webkit') is True for line in state['lines'][len(absent['before']['lines']):]),
          timeout=10, description='auto fallback after engine null')
    lines = snapshot['lines'][len(absent['before']['lines']):]
    null_line, = [line for line in lines if line['message'] == {'engine': None, 'reason': 'not-found'}]
    spawns = snapshot['spawns'][len(absent['before']['spawns']):]
    assert [spawn['engine'] for spawn in spawns] == ['chromium', 'webkit'], spawns
    assert spawns[0]['fixture']['noBrowser'], spawns
    # Shell's own "no browser" reaches the child as a literal null. An omitted argument would
    # let the child rediscover, and its restricted PATH would report not-found as well.
    size = next(index for index, arg in enumerate(spawns[0]['argv']) if arg and arg.startswith('--window-size='))
    assert spawns[0]['browser'] is None and spawns[0]['argv'][size + 1:] == ['null'], spawns
    assert has_script(spawns[0]['argv'], 'magic-pointer-chromium.js'), spawns
    assert has_script(spawns[1]['argv'], 'magic-pointer-web.js'), spawns
    elapsed = spawns[1]['time'] - absent['time']
    assert 0 <= elapsed < 2000 and null_line['time'] <= spawns[1]['time'], (elapsed, lines, spawns)
    print(f'PASS 6b auto with no browser on PATH consumes engine null and starts WebKit in {elapsed:.0f} ms (<2 s)', flush=True)

    configure(engine='auto')
    lifecycle = launch('before-disable')
    placed(lifecycle)
    table = track()
    shutdown_identities = set(owned)
    helper_pid = snapshot['helpers'][-1]['processPid']
    browser_pid = next(message['pid'] for message in reversed(messages(snapshot)) if message.get('engine') == 'chromium')
    for pid in (helper_pid, browser_pid):
        assert any(identity[0] == pid and alive(identity, table) for identity in shutdown_identities), (pid, shutdown_identities)
    disable_at = time.monotonic()
    assert command('disable')['requested'], 'disableExtension rejected request'
    until(lambda state: state['state'] == 2 and not state['available'], timeout=5, description='disabled state')
    wait_dead(shutdown_identities, disable_at + 5)
    assert command('enable')['requested'], 'enableExtension rejected request'
    until(lambda state: state['state'] == 1 and state['available'], timeout=15, description='reenabled feature')
    again = launch('after-enable')
    placed(again)
    assert snapshot['engine'] == 'chromium' and not snapshot['chromiumUnavailable'], snapshot['engine']
    print('PASS 7 disableExtension ends the helper and all observed browser descendants within 5 s; enable restores case 1', flush=True)

    configure()
    signin = launch('signin', mode='signin')
    until(lambda state: next((line for line in state['lines'][len(signin['before']['lines']):] if
                        line['message'].get('stage') == 'page' and line['message'].get('provider') == 'gemini'), None),
                      description='provider attached before sign-in redirect')
    signin_enter.set()
    until(lambda state: (window := provider_window(state, 'gemini')) and window['title'] == 'Sign in fixture' and
          near(window['rect'], expected_rect(state)), timeout=5, description='sign-in window placed by its own title')
    signin_window = provider_window(snapshot, 'gemini')
    placement, = snapshot['providers']
    assert placement['placement'] == 'title', placement
    assert_first_placement(signin_window, signin)
    assert any(report['kind'] == 'signin' for report in reports), reports
    assert not any(report.get('tag') == signin['tag'] and report['kind'] == 'send' for report in reports), reports
    lines = snapshot['lines'][len(signin['before']['lines']):]
    assert any(line['message'].get('stage') == 'title' and line['message'].get('provider') == 'gemini' and
               line['message'].get('title') == 'Sign in fixture' for line in lines), lines
    assert not any(line['message'].get('stage') == 'startup' and
                   line['message'].get('title') == 'Sign in fixture' for line in lines), lines
    signin_leave.set()
    _, signed_in_window = sent(signin)
    assert signed_in_window['id'] == signin_window['id'], (signed_in_window, signin_window)
    assert not any(line['message'].get('stage') == 'startup' and line['message'].get('title') == 'Sign in fixture'
                   for line in snapshot['lines'][len(signin['before']['lines']):]), snapshot['lines']
    assert attachment_notifications(snapshot) == attachment_notifications(signin['before']), snapshot['notifications']
    print('PASS 8 sign-in redirect stays owned by Gemini, starts at placement before title matching and sends after returning', flush=True)

    close_startup.clear()
    startup_closed.clear()
    redirect_startup.set()
    startup_destination = f'{base}/fixture?provider=gemini&tag=overlap-gemini&mode=accept'
    configure(fixture=dict(startupUrl=f'{base}/startup'))
    overlapping_gemini = launch('overlap-gemini')
    until(lambda state: any(window['title'] == 'Browser startup fixture' for window in state['windows']),
          description='startup window before overlapping hand-offs')
    startup_window, = [window for window in snapshot['windows'] if window['title'] == 'Browser startup fixture']
    overlapping_chatgpt = launch('overlap-chatgpt', provider='chatgpt')
    until(lambda state: len(state['helpers'][-1]['requests']) == 2 and
          {entry['provider'] for entry in state['helpers'][-1]['requests']} == {'gemini', 'chatgpt'} and
          all(not entry['retried'] for entry in state['helpers'][-1]['requests']),
          description='both providers pending in the first helper')
    assert not snapshot['providers'], snapshot['providers']
    close_startup.set()
    # Both sends can finish in either order; focus belongs to the last placed
    # window, so check each placement without requiring both to be focused.
    _, gemini_window = sent(overlapping_gemini)
    _, chatgpt_window = sent(overlapping_chatgpt)
    until(lambda state: all((window := provider_window(state, provider)) and
                            near(window['rect'], expected_rect(state)) for provider in ('gemini', 'chatgpt')),
          timeout=5, description='both retried provider windows placed')
    gemini_window = provider_window(snapshot, 'gemini')
    chatgpt_window = provider_window(snapshot, 'chatgpt')
    assert gemini_window['id'] != chatgpt_window['id'], snapshot['providers']
    assert_first_placement(startup_window, overlapping_gemini)
    lines = snapshot['lines'][len(overlapping_gemini['before']['lines']):]
    closed = [line for line in lines if line['message'].get('reason') == 'browser-closed']
    assert [(line['message']['provider'], line['message']['image']) for line in closed] == [
        ('gemini', overlapping_gemini['image']), ('chatgpt', overlapping_chatgpt['image'])], closed
    spawns = snapshot['spawns'][len(overlapping_gemini['before']['spawns']):]
    assert [spawn['engine'] for spawn in spawns] == ['chromium', 'chromium'], spawns
    ready_lines = [line for line in lines if line['message'].get('engine') == 'chromium']
    assert len(ready_lines) == 2 and all(line['helper'] == ready_lines[0]['helper'] for line in closed), lines
    retry_helper = ready_lines[1]['helper']
    retry_requests = [entry for entry in snapshot['helpers'] if entry['id'] == retry_helper][0]['requests']
    assert not retry_requests, retry_requests
    for provider, window in (('gemini', gemini_window), ('chatgpt', chatgpt_window)):
        assert window['pid'] == ready_lines[1]['message']['pid'] and window['transient'] is None, window
        assert sum(line['helper'] == retry_helper and line['message'].get('stage') == 'page' and
                   line['message'].get('provider') == provider for line in lines) == 1, lines
        assert any(move['id'] == window['id'] and move['method'] == 'move_resize_frame' for move in snapshot['moves']), window
    assert attachment_notifications(snapshot) == attachment_notifications(overlapping_gemini['before']), snapshot['notifications']
    print('PASS 9 overlapping Gemini and ChatGPT survive startup close, share exactly one retry helper and each send and place', flush=True)

    # Hold each startup until both requests have reached that helper. Closing its
    # only real window exercises both the attaching request and the queued one.
    close_startup.clear()
    startup_closed.clear()
    redirect_startup.clear()
    configure(fixture=dict(startupUrl=f'{base}/startup'))
    twice_gemini = launch('overlap-twice-gemini')
    until(lambda state: any(window['title'] == 'Browser startup fixture' for window in state['windows']),
          description='startup window before two exhausted retries')
    last_png = selection_png(b'\0\0\xff')
    twice_chatgpt = launch('overlap-twice-chatgpt', provider='chatgpt', image_png=last_png)
    until(lambda state: len(state['helpers'][-1]['requests']) == 2 and
          all(not entry['retried'] for entry in state['helpers'][-1]['requests']),
          description='both providers in first startup helper')
    first_helper = snapshot['helpers'][-1]['id']
    startup_window, = [window for window in snapshot['windows'] if window['title'] == 'Browser startup fixture']
    command('close-window', window=startup_window['id'])
    until(lambda state: state['helpers'][-1]['id'] != first_helper and
          len(state['helpers'][-1]['requests']) == 2 and
          all(entry['retried'] for entry in state['helpers'][-1]['requests']) and
          any(window['title'] == 'Browser startup fixture' and
              window['pid'] == state['helpers'][-1]['pid'] for window in state['windows']),
          description='both providers waiting in the shared retry helper')
    retry_helper = snapshot['helpers'][-1]['id']
    startup_window, = [window for window in snapshot['windows'] if window['title'] == 'Browser startup fixture']
    command('close-window', window=startup_window['id'])
    until(lambda state: state['helpers'][-1]['stopped'] and state['helpers'][-1]['exited'] and
          len(attachment_notifications(state)) == len(attachment_notifications(twice_gemini['before'])) + 2,
          timeout=10, description='one attachment notification per exhausted retry')
    lines = snapshot['lines'][len(twice_gemini['before']['lines']):]
    failures = [line for line in lines if line['message'].get('stage') == 'failed']
    expected_failures = [('gemini', twice_gemini['image']), ('chatgpt', twice_chatgpt['image'])]
    for helper_id in (first_helper, retry_helper):
        helper_failures = [line['message'] for line in failures if line['helper'] == helper_id]
        assert [(message['provider'], message['image']) for message in helper_failures] == expected_failures, failures
        assert all(message.get('reason') == 'browser-closed' for message in helper_failures), failures
    assert len(failures) == 4 and not any(line['message'].get('stage') in ('page', 'sent') for line in lines), lines
    assert [spawn['engine'] for spawn in snapshot['spawns'][len(twice_gemini['before']['spawns']):]] == [
        'chromium', 'chromium'], snapshot['spawns']
    assert all(not helper['requests'] for helper in snapshot['helpers'] if helper['id'] in (first_helper, retry_helper))
    clipboard = command('clipboard-image')
    assert clipboard['image'] and base64.b64decode(clipboard['image']) == last_png, clipboard
    assert not snapshot['providers'] and not snapshot.get('engine'), snapshot
    print('PASS 9b both startup browsers close: two helpers, one notification per request and the last PNG on the clipboard', flush=True)

    configure()
    closing_first = launch('close-after-first')
    _, closing_window = placed(closing_first)
    closing_second = launch('close-after-second')
    _, reused_window = sent(closing_second)
    assert reused_window['id'] == closing_window['id'], (closing_window, reused_window)
    assert len(snapshot['spawns']) == len(closing_first['before']['spawns']) + 1, snapshot['spawns']
    before_close = status()
    command('close-window', window=reused_window['id'])
    until(lambda state: state['helpers'][-1]['stopped'] and state['helpers'][-1]['exited'],
          timeout=5, description='browser closed after two completed sends')
    quiet_until = time.monotonic() + 3
    while time.monotonic() < quiet_until:
        state = status()
        assert state['spawns'] == before_close['spawns'], state['spawns']
        assert state['notifications'] == before_close['notifications'], state['notifications']
        time.sleep(.1)
    assert not snapshot['helpers'][-1]['requests'] and not snapshot['providers'] and not snapshot.get('engine'), snapshot
    assert not any(line['message'].get('reason') == 'browser-closed' for line in
                   snapshot['lines'][len(closing_first['before']['lines']):]), snapshot['lines']
    for request in (closing_first, closing_second):
        assert sum(report.get('tag') == request['tag'] and report['kind'] == 'send' for report in reports) == 1, reports
    print('PASS 10 closing a reused Gemini window after both sends never retries or notifies within 3 s', flush=True)

    close_startup.clear()
    startup_closed.clear()
    redirect_startup.set()
    startup_destination = f'{base}/fixture?provider=gemini&tag=same-provider-first&mode=accept'
    configure(fixture=dict(startupUrl=f'{base}/startup'))
    same_first = launch('same-provider-first')
    until(lambda state: any(window['title'] == 'Browser startup fixture' for window in state['windows']),
          description='startup window before two Gemini hand-offs')
    startup_window, = [window for window in snapshot['windows'] if window['title'] == 'Browser startup fixture']
    same_second = launch('same-provider-second', image_png=last_png)
    same_chatgpt = launch('same-provider-chatgpt', provider='chatgpt')
    same_requests = (same_first, same_second, same_chatgpt)
    until(lambda state: len(state['helpers'][-1]['requests']) == 3 and
          [entry['provider'] for entry in state['helpers'][-1]['requests']] == ['gemini', 'gemini', 'chatgpt'] and
          all(not entry['retried'] for entry in state['helpers'][-1]['requests']) and
          all(entry['complete'] for entry in state['launches']),
          description='three distinct hand-offs pending in first startup helper')
    first_helper = snapshot['helpers'][-1]['id']
    ids = [handoff_id(snapshot, request) for request in same_requests]
    assert len(set(ids)) == 3 and all(isinstance(value, int) for value in ids), ids
    assert [entry['handoff'] for entry in snapshot['helpers'][-1]['requests']] == ids, snapshot['helpers'][-1]
    close_startup.set()
    for request in same_requests:
        sent(request)
    until(lambda state: all((window := provider_window(state, provider)) and
                            near(window['rect'], expected_rect(state)) for provider in ('gemini', 'chatgpt')),
          timeout=5, description='same-provider retries place both provider windows')
    lines = snapshot['lines'][len(same_first['before']['lines']):]
    closed = [line for line in lines if line['message'].get('reason') == 'browser-closed']
    assert [(line['message']['handoff'], line['message']['provider'], line['message']['image']) for line in closed] == [
        (handoff_id(snapshot, request), request['provider'], request['image']) for request in same_requests], closed
    assert all(line['helper'] == first_helper for line in closed), closed
    ready_lines = [line for line in lines if line['message'].get('engine') == 'chromium']
    assert len(ready_lines) == 2, ready_lines
    retry_helper = ready_lines[-1]['helper']
    retry_stages = [line['message'] for line in lines if line['helper'] == retry_helper and
                    line['message'].get('stage') == 'request']
    assert [message['handoff'] for message in retry_stages] == ids, retry_stages
    assert retry_stages[0]['target'] == retry_stages[1]['target'] != retry_stages[2]['target'], retry_stages
    for request in same_requests:
        assert sum(line['helper'] == retry_helper and line['message'].get('stage') == 'sent' and
                   line['message'].get('handoff') == handoff_id(snapshot, request) for line in lines) == 1, lines
    assert [spawn['engine'] for spawn in snapshot['spawns'][len(same_first['before']['spawns']):]] == [
        'chromium', 'chromium'], snapshot['spawns']
    assert not snapshot['helpers'][-1]['requests'], snapshot['helpers'][-1]
    assert_first_placement(startup_window, same_first)
    assert attachment_notifications(snapshot) == attachment_notifications(same_first['before']), snapshot['notifications']
    print('PASS 11 three startup hand-offs keep their ids, share one retry helper and all send; second Gemini uses its own PNG', flush=True)

    configure()
    existing_gemini = launch('existing-gemini')
    _, existing_window = placed(existing_gemini)
    first_helper = snapshot['helpers'][-1]['id']
    browser_pid = snapshot['helpers'][-1]['pid']
    # Freeze only the scratch browser so opening ChatGPT cannot finish before
    # the second Gemini request queues behind it. The helper keeps reading stdin.
    signal_browser(browser_pid, signal.SIGSTOP)
    opening_chatgpt = launch('opening-chatgpt', provider='chatgpt')
    queued_gemini = launch('queued-existing-gemini', image_png=last_png)
    queued_requests = (opening_chatgpt, queued_gemini)
    until(lambda state: state['helpers'][-1]['id'] == first_helper and
          len(state['helpers'][-1]['requests']) == 2 and
          all(entry['complete'] for entry in state['launches']),
          timeout=5, description='ChatGPT opening and second Gemini queued behind it')
    # Give the helper its stdin turn while the browser's target creation is held.
    time.sleep(.5)
    status()
    assert not any(request_stage(snapshot, request, 'request') for request in queued_requests), snapshot['lines']
    signal_browser(browser_pid, signal.SIGKILL)
    for request in queued_requests:
        sent(request)
    until(lambda state: all((window := provider_window(state, provider)) and
                            near(window['rect'], expected_rect(state)) for provider in ('gemini', 'chatgpt')),
          timeout=5, description='queued reuse retries place both provider windows')
    lines = snapshot['lines'][len(existing_gemini['before']['lines']):]
    closed = [line for line in lines if line['message'].get('reason') == 'browser-closed']
    assert [(line['message']['handoff'], line['message']['provider'], line['message']['image']) for line in closed] == [
        (handoff_id(snapshot, request), request['provider'], request['image']) for request in queued_requests], closed
    assert all(line['helper'] == first_helper for line in closed), closed
    ready_lines = [line for line in lines if line['message'].get('engine') == 'chromium']
    assert len(ready_lines) == 2, ready_lines
    retry_helper = ready_lines[-1]['helper']
    retry_stages = [line['message'] for line in lines if line['helper'] == retry_helper and
                    line['message'].get('stage') == 'request']
    assert [message['handoff'] for message in retry_stages] == [
        handoff_id(snapshot, request) for request in queued_requests], retry_stages
    assert provider_window(snapshot, 'gemini')['id'] != existing_window['id'], snapshot['providers']
    assert [spawn['engine'] for spawn in snapshot['spawns'][len(existing_gemini['before']['spawns']):]] == [
        'chromium', 'chromium'], snapshot['spawns']
    assert snapshot['engine'] == 'chromium' and not snapshot['chromiumUnavailable'], snapshot
    assert not snapshot['helpers'][-1]['requests'], snapshot['helpers'][-1]
    assert attachment_notifications(snapshot) == attachment_notifications(existing_gemini['before']), snapshot['notifications']
    for request in (existing_gemini, *queued_requests):
        assert sum(report.get('tag') == request['tag'] and report['kind'] == 'send' for report in reports) == 1, reports
    print('PASS 11b browser killed while ChatGPT opens: queued Gemini reuse retries with its id and second PNG, each sends once', flush=True)

    configure()
    # Reproduce a launcher child owning our scratch profile without a DevTools
    # pipe. It serves a loopback fixture and is never the user's browser.
    orphan_process = subprocess.Popen([browser['executable'], f'--user-data-dir={profile}',
                                      '--no-first-run', '--no-default-browser-check', '--ozone-platform=wayland',
                                      f'--app={base}/fixture?provider=gemini&tag=orphan'], stdout=log, stderr=log)
    remember_pid(orphan_process.pid, ('started', orphan_process.pid), processes())
    until(lambda state: any(report.get('tag') == 'orphan' and report['kind'] == 'loaded' for report in reports) and
          any(window['title'] == 'MP fixture gemini orphan' for window in state['windows']),
          timeout=15, description='no-pipe browser loaded the orphan fixture')
    orphan_window, = [window for window in snapshot['windows'] if window['title'] == 'MP fixture gemini orphan']
    recovered = launch('after-orphan')
    placed(recovered)
    lines = snapshot['lines'][len(recovered['before']['lines']):]
    orphan_lines = [line for line in lines if line['message'].get('stage') == 'orphan']
    assert orphan_lines and all(line['message']['pid'] == orphan_window['pid'] for line in orphan_lines), lines
    assert [line['message']['signal'] for line in orphan_lines] in (['TERM'], ['TERM', 'KILL']), orphan_lines
    ready_line, = [line for line in lines if line['message'].get('engine') == 'chromium']
    assert ready_line['message']['pid'] != orphan_window['pid'], ready_line
    assert not any(line['message'].get('engine') is None and 'engine' in line['message'] for line in lines), lines
    assert snapshot['engine'] == 'chromium' and not snapshot['chromiumUnavailable'], snapshot
    spawns = snapshot['spawns'][len(recovered['before']['spawns']):]
    assert [spawn['engine'] for spawn in spawns] == ['chromium'], spawns
    orphan_process.wait(timeout=5)
    assert orphan_window['id'] not in [window['id'] for window in snapshot['windows']], snapshot['windows']
    assert attachment_notifications(snapshot) == attachment_notifications(recovered['before']), snapshot['notifications']
    assert browser_signals and all(has_profile(cmdline) for _, _, cmdline in browser_signals), browser_signals
    print('PASS 12 profile-verified no-pipe orphan cleared; one helper recovers and sends on Chromium without disabling it', flush=True)

    configure(engine='auto', fixture=dict(failStartOnce=True))
    fallback = launch('transient-webkit')
    until(lambda state: state.get('engine') == 'webkit' and
          any(line['message'].get('webkit') is True for line in
              state['lines'][len(fallback['before']['lines']):]), timeout=15, description='transient WebKit fallback ready')
    webkit_helper = snapshot['helpers'][-1]['id']
    webkit_window = None
    for tag in ('transient-webkit', 'keep-webkit'):
        request = fallback if tag == fallback['tag'] else launch(tag, image_png=last_png)
        until(lambda state: any(line['helper'] == webkit_helper and line['message'].get('stage') == 'sent' and
                                line['message'].get('handoff') == handoff_id(state, request) for line in state['lines']) and
              any(report.get('tag') == tag and report['kind'] == 'send' for report in reports),
              timeout=20, description=f'{tag}: WebKit sent and HTTP receipt')
        receipt, = [report for report in reports if report.get('tag') == tag and report['kind'] == 'send']
        assert receipt['text'] == f'Question for {tag}', receipt
        assert [base64.b64decode(image) for image in receipt['files']] == [request['png']], receipt
        window, = [window for window in snapshot['windows'] if
                   window['gtk_application_id'] == 'org.gnome.Andromeda.MagicPointer.Web' and window['transient'] is None]
        if webkit_window is not None:
            assert window['id'] == webkit_window['id'] and window['pid'] == webkit_window['pid'], (window, webkit_window)
        webkit_window = window
        assert snapshot['choice'] == 'auto' and snapshot['engine'] == 'webkit', snapshot
        assert snapshot['chromiumStartFailures'] == 1 and not snapshot['chromiumUnavailable'], snapshot
        assert snapshot['helpers'][-1]['id'] == webkit_helper and not snapshot['helpers'][-1]['stopped'] and \
            not snapshot['helpers'][-1]['exited'] and not snapshot['helpers'][-1]['requests'], snapshot['helpers'][-1]
        assert [spawn['engine'] for spawn in snapshot['spawns'][len(fallback['before']['spawns']):]] == [
            'chromium', 'webkit'], snapshot['spawns']
    lines = snapshot['lines'][len(fallback['before']['lines']):]
    assert sum(line['message'] == {'engine': None, 'reason': 'start-failed'} for line in lines) == 1, lines
    # Rev X keeps an empty helper alive if it owns restored text. Transfer that
    # clipboard to Shell before closing its last window so it can exit normally.
    command('clipboard', text='Shell owns the clipboard after WebKit')
    command('close-window', window=webkit_window['id'])
    until(lambda state: not state.get('engine') and
          next(helper for helper in state['helpers'] if helper['id'] == webkit_helper)['exited'] and
          all(window['id'] != webkit_window['id'] for window in state['windows']),
          timeout=5, description='last WebKit window closes and fallback helper exits')
    resumed = launch('chromium-after-webkit')
    placed(resumed)
    assert snapshot['engine'] == 'chromium' and not snapshot['chromiumUnavailable'] and \
        snapshot['chromiumStartFailures'] == 0, snapshot
    assert [spawn['engine'] for spawn in snapshot['spawns'][len(fallback['before']['spawns']):]] == [
        'chromium', 'webkit', 'chromium'], snapshot['spawns']
    assert attachment_notifications(snapshot) == attachment_notifications(fallback['before']), snapshot['notifications']
    print('PASS 13 transient failure keeps two hand-offs in the same live WebKit window; Chromium resumes after it exits', flush=True)

    configure()
    for case, mode, trusted_drops in (('14', 'move', 1), ('14b', 'move-retry', 2)):
        request = launch(f'moving-composer-{case}', mode=mode)
        receipt, _ = placed(request, trusted_drops=trusted_drops) if case == '14' else \
            sent(request, trusted_drops=trusted_drops)
        moved, = [report for report in reports if report.get('tag') == request['tag'] and
                  report.get('documentId') == receipt['documentId'] and report['kind'] == 'moved']
        assert moved['before']['x'] != moved['after']['x'] and moved['before']['y'] != moved['after']['y'], moved
        lines = snapshot['lines'][len(request['before']['lines']):]
        pastes = [line['message'] for line in lines if line['message'].get('stage') == 'paste' and
                  line['message'].get('handoff') == handoff_id(snapshot, request)]
        assert [(message['index'], message.get('retry', 0)) for message in pastes] == [
            (0, retry) for retry in range(trusted_drops)], pastes
        assert not request_stage(snapshot, request, 'drop'), messages(snapshot)
        assert attachment_notifications(snapshot) == attachment_notifications(request['before']), snapshot['notifications']
        print(f'PASS {case} composer moves after focus: {trusted_drops} trusted drop(s), one PNG attached and sent', flush=True)

    configure()
    slow = launch('slow-first-attachment', mode='slow-attachment')
    receipt, _ = placed(slow)
    document_reports = [report for report in reports if report.get('tag') == slow['tag'] and
                        report.get('documentId') == receipt['documentId']]
    drop, = [report for report in document_reports if report['kind'] == 'drop']
    attached, = [report for report in document_reports if report['kind'] == 'attached']
    assert attached['count'] == 1 and attached['time'] - drop['time'] >= 1600, document_reports
    retries = [report for report in document_reports if report['kind'] == 'paste-queued' and report['retry'] == 1]
    assert len(retries) <= 1 and all(report['time'] - drop['time'] >= 1500 for report in retries), document_reports
    assert not request_stage(snapshot, slow, 'drop'), messages(snapshot)
    assert attachment_notifications(snapshot) == attachment_notifications(slow['before']), snapshot['notifications']
    print('PASS 14c first preview arrives after 1.6 s: one trusted drop, one attachment, no duplicate retry', flush=True)

    configure(fixture=dict(retryDelay=3200))
    delayed = launch('delayed-trusted-retry', mode='slow-retry')
    receipt, _ = placed(delayed, trusted_drops=2)
    document_reports = [report for report in reports if report.get('tag') == delayed['tag'] and
                        report.get('documentId') == receipt['documentId']]
    queued, = [report for report in document_reports if report['kind'] == 'paste-queued' and report['retry'] == 1]
    drops = [report for report in document_reports if report['kind'] == 'drop']
    assert len(drops) == 2 and drops[-1]['time'] - queued['time'] >= 3200, document_reports
    attached, = [report for report in document_reports if report['kind'] == 'attached']
    assert attached['count'] == 1 and attached['time'] >= drops[-1]['time'], document_reports
    assert not request_stage(snapshot, delayed, 'drop'), messages(snapshot)
    assert attachment_notifications(snapshot) == attachment_notifications(delayed['before']), snapshot['notifications']
    print('PASS 14d retry dispatch delayed 3.2 s: waits for acknowledgement, two trusted drops and exactly one attachment', flush=True)

    configure()
    for provider in ('gemini', 'chatgpt'):
        request = launch(f'narrow-layout-{provider}', provider=provider, mode='drawer-resize')
        receipt, window = placed(request)
        width, height = (expected_rect(snapshot)[key] for key in ('width', 'height'))
        assert width < 700, (width, snapshot)
        # --window-size includes the browser's client-side shadow; the Shell then sizes the
        # visible frame, so the page grows by that inset (590 -> 622 at 622 px). It must
        # load narrow and never reach a wide layout.
        loaded = [report for report in reports if report.get('tag') == request['tag'] and report['kind'] == 'loaded']
        assert loaded and width - 64 <= loaded[0]['innerWidth'] <= width, (loaded, width)
        sized = [report for report in reports if report.get('tag') == request['tag'] and report['kind'] in ('loaded', 'viewport')]
        assert all(report['innerWidth'] < 700 for report in sized), sized
        assert not receipt['escapes'], receipt
        assert not any(report.get('tag') == request['tag'] and report['kind'] == 'backdrop' for report in reports), reports
        assert not request_stage(snapshot, request, 'drop'), messages(snapshot)
        assert attachment_notifications(snapshot) == attachment_notifications(request['before']), snapshot['notifications']
        if provider == 'gemini':
            spawn, = snapshot['spawns'][len(request['before']['spawns']):]
            size_index = spawn['argv'].index(f'--window-size={width},{height}')
            assert spawn['argv'][size_index - 1].startswith(f'{base}/fixture?'), spawn
            # A relaunch for another provider must get the requested size even
            # when the browser's last window was resized wider by the user.
            command('adjust', window=window['id'], rect={**window['rect'], 'width':900})
            until(lambda state: provider_window(state, 'gemini')['rect']['width'] == 900,
                  timeout=5, description='wide Gemini window before app relaunch')
        else:
            assert snapshot['spawns'] == request['before']['spawns'], snapshot['spawns']
    print('PASS 15 initial and second-provider app windows load at placement width with no drawer or layout switch', flush=True)

    for case, mode in (('15b', 'drawer-open'), ('15c', 'covered-centre')):
        configure()
        request = launch(f'visible-composer-{case}', mode=mode)
        receipt, _ = placed(request)
        document_reports = [report for report in reports if report.get('tag') == request['tag'] and
                            report.get('documentId') == receipt['documentId']]
        point, = [report for report in document_reports if report['kind'] == 'drop-point']
        assert point['accepted'], point
        if case == '15b':
            assert receipt['escapes'] == [dict(type=kind, key='Escape', code='Escape', keyCode=27, trusted=True)
                                          for kind in ('keydown', 'keyup')], receipt
            opened, = [report for report in document_reports if report['kind'] == 'backdrop']
            assert opened['reason'] == 'fixture', opened
            closed, = [report for report in document_reports if report['kind'] == 'backdrop-closed']
            escape, = [report for report in document_reports if report['kind'] == 'escape' and report['type'] == 'keydown']
            assert closed['time'] - escape['time'] >= 500 and point['time'] >= closed['time'], document_reports
        else:
            assert not receipt['escapes'] and point['centreCovered'], (receipt, point)
            assert abs(point['x'] - point['centre']['x']) > 24 or abs(point['y'] - point['centre']['y']) > 24, point
        assert not request_stage(snapshot, request, 'drop'), messages(snapshot)
        assert attachment_notifications(snapshot) == attachment_notifications(request['before']), snapshot['notifications']
        print(f'PASS {case} {mode}: one trusted drop, one PNG attached and sent; '
              f'{len(receipt["escapes"]) // 2} Escape press(es)', flush=True)

    configure()
    status()
    larger = max(snapshot['monitors'], key=lambda monitor: monitor['area']['height'])
    smaller = min(snapshot['monitors'], key=lambda monitor: monitor['area']['height'])
    assert smaller['index'] != larger['index'], snapshot
    command('monitor', monitor=larger['index'])
    large = launch('per-handoff-large', mode='drawer-resize')
    placed(large)
    first_rect = expected_rect(large['before'])
    command('monitor', monitor=smaller['index'])
    small = launch('per-handoff-small', provider='chatgpt', mode='drawer-resize')
    # Changing the overlay's monitor while the new provider opens must not alter
    # either its launch size or the rect captured before it entered the queue.
    command('monitor', monitor=larger['index'])
    receipt, window = placed(small)
    small_rect = expected_rect(small['before'])
    assert first_rect['width'] - small_rect['width'] > 64, (first_rect, small_rect)
    assert window['monitor'] == smaller['index'] and near(window['rect'], small_rect), window
    entry = next(entry for entry in snapshot['launches'] if entry['id'] == small['launch'])
    assert entry['placement'] == dict(monitor=smaller['index'], **small_rect), entry
    assert snapshot['spawns'] == small['before']['spawns'], snapshot['spawns']
    spawn, = snapshot['spawns'][len(large['before']['spawns']):]
    assert f"--window-size={first_rect['width']},{first_rect['height']}" in spawn['argv'], spawn
    lines = snapshot['lines'][len(small['before']['lines']):]
    assert not any(line['message'].get('stage') == 'fallback-window' for line in lines), lines
    sized = [report for report in reports if report.get('tag') == small['tag'] and
             report['kind'] in ('loaded', 'viewport')]
    # A running Chromium ignores --window-size on a forwarded --app launch, so the second window
    # opens at the first launch's size and is then placed smaller. Both are narrow layouts.
    assert sized and all(report['innerWidth'] < 700 for report in sized), (sized, small_rect)
    assert not receipt['escapes'] and not request_stage(snapshot, small, 'drop'), receipt
    assert not any(report.get('tag') == small['tag'] and report['kind'] == 'backdrop' for report in reports), reports
    assert attachment_notifications(snapshot) == attachment_notifications(small['before']), snapshot['notifications']
    print('PASS 15d second provider on a smaller monitor stays narrow and places at its captured rect after the overlay switches back', flush=True)

    reasons = {'attachment', 'text', 'send-control', 'verification', 'no-page', 'sign-in-timeout',
               'page-changed', 'browser-closed', 'invalid-drop', 'error'}
    failures = [line['message'] for line in snapshot['lines'] if line['message'].get('stage') == 'failed']
    assert failures and all(message.get('reason') in reasons for message in failures), failures
    logged = failure_logs(shell_log_lines())
    # The snapshot's line history restarts with the extension (case 7), so match formats, not counts.
    assert logged, failures
    assert all(re.fullmatch(r'Glint: (gemini|chatgpt|claude) hand-off failed: ([a-z-]+)', warning) and
               warning.rsplit(': ', 1)[-1] in reasons for warning in logged), logged


signal.signal(signal.SIGTERM, interrupted)
signal.signal(signal.SIGINT, interrupted)
failed = False
try:
    shell = subprocess.Popen([gnome_shell, '--headless', '--virtual-monitor', '1366x1000',
                              '--virtual-monitor', '1000x700', '--no-x11',
                              '--wayland-display=' + os.environ['WAYLAND_DISPLAY']],
                             env=shell_env, stdout=log, stderr=log)
    # First command can be queued before the driver loads; wait for real features too.
    command('status', timeout=25)
    until(lambda state: state['state'] == 1 and state['available'] and state['desktop'],
          description='Andromeda magic-pointer and desktop')
    assert (Path(os.environ['XDG_RUNTIME_DIR']) / os.environ['WAYLAND_DISPLAY']).is_socket()

    if flatpak_dir:
        prepare_flatpak_entries()
    gemini, chatgpt = launch_cases()
    if flatpak_dir:
        flatpak_gates(gemini, chatgpt)
    else:
        native_cases()
    stop_shell()
    wait_dead(set(owned), time.monotonic() + 5)
    if flatpak_dir:
        assert not (profile / 'glint-drops').exists(), 'The helper left its drop directory after shutdown'
except BaseException:
    failed = True
    print('FAIL: latest Shell facts:\n' + json.dumps(snapshot, indent=2), file=sys.stderr, flush=True)
    raise
finally:
    # Observe descendants for exit checks, but signal ONLY directly started or
    # reported pids, guarded against reuse. Browser signals also require our profile.
    table = track()
    for identity in roots:
        if alive(identity, table):
            try:
                if identity in browser_roots:
                    signal_browser(identity[0], signal.SIGKILL)
                else:
                    os.kill(identity[0], signal.SIGKILL)
            except ProcessLookupError:
                pass
    if orphan_process is not None:
        orphan_process.wait(timeout=5)
    if shell is not None and shell.poll() is None:
        shell.terminate()
        try:
            shell.wait(timeout=5)
        except subprocess.TimeoutExpired:
            shell.kill()
            shell.wait(timeout=5)
    server.shutdown()
    server.server_close()
    log.flush()
    log.seek(0)
    diagnostics = log.read()
    error_check = subprocess.run(['gjs', '-m', str(repo / 'tools/probe/check-shell-log.js'),
        str(scratch / 'shell.log'), "JS ERROR|CRITICAL|Can't update stage views"], capture_output=True, text=True)
    if failed:
        print('Shell log:\n' + diagnostics, file=sys.stderr)
    if error_check.returncode:
        print('FAIL: Shell log check:\n' + error_check.stdout + error_check.stderr, file=sys.stderr)
        if not failed:
            raise AssertionError('Shell emitted JS ERROR, CRITICAL or allocation warnings')
    log.close()
print('PASS Shell log: no JS ERROR, CRITICAL or Can\'t update stage views', flush=True)
print(f'DONE ({time.monotonic() - started:.1f} s)', flush=True)
PY
