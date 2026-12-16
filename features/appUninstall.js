import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Animation from 'resource:///org/gnome/shell/ui/animation.js';
import * as AppFavorites from 'resource:///org/gnome/shell/ui/appFavorites.js';
import {CheckBox} from 'resource:///org/gnome/shell/ui/checkBox.js';
import * as ParentalControlsManager from 'resource:///org/gnome/shell/misc/parentalControlsManager.js';
import * as Dialog from 'resource:///org/gnome/shell/ui/dialog.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import * as ModalDialog from 'resource:///org/gnome/shell/ui/modalDialog.js';

import {classifyAppUninstall, flatpakDataState, isProtectedApp, packageRemovalText, protectedPackage,
    removeCustomOverride, uninstallText, webAppText} from '../lib/appUninstall.js';
import {appIsCustomized} from '../lib/appIconOverrides.js';
import {liveAppIcon} from '../lib/appIdentity.js';
import {appMenuRunning, canFavoriteApp, canOpenAppWindow, canShowAppDetails, closeApp, hasDesktopEntry, newAppWindow,
    SETTINGS_APP_ID, showAppDetails} from '../lib/appMenuActions.js';
import {saveFavorite} from '../lib/favoriteOrder.js';
import {WindowParentWatch} from '../lib/hiddenWindows.js';
import {addDialogShadow} from '../lib/softShadow.js';
import {themeSound} from '../lib/soundTheme.js';

const BUS_NAME = 'org.gnome.Shell.Extensions.Andromeda.Apps';
const OBJECT_PATH = '/org/gnome/Shell/Extensions/Andromeda/Apps';
const INTERFACE = `<node>
  <interface name="${BUS_NAME}">
    <method name="CanUninstall">
      <arg name="app_id" type="s" direction="in"/>
      <arg name="ok" type="b" direction="out"/>
      <arg name="kind" type="s" direction="out"/>
    </method>
    <method name="Uninstall">
      <arg name="app_id" type="s" direction="in"/>
    </method>
    <method name="GetAppState">
      <arg name="app_id" type="s" direction="in"/>
      <arg name="running" type="b" direction="out"/>
      <arg name="favorite" type="b" direction="out"/>
      <arg name="customized" type="b" direction="out"/>
      <arg name="removable" type="b" direction="out"/>
      <arg name="new_window" type="b" direction="out"/>
      <arg name="details" type="b" direction="out"/>
      <arg name="can_favorite" type="b" direction="out"/>
    </method>
    <method name="NewWindow">
      <arg name="app_id" type="s" direction="in"/>
    </method>
    <method name="CloseApp">
      <arg name="app_id" type="s" direction="in"/>
    </method>
    <method name="ShowDetails">
      <arg name="app_id" type="s" direction="in"/>
    </method>
    <method name="SetFavorite">
      <arg name="app_id" type="s" direction="in"/>
      <arg name="on" type="b" direction="in"/>
    </method>
    <signal name="Uninstalled">
      <arg name="app_id" type="s"/>
    </signal>
    <signal name="AppStateChanged">
      <arg name="app_id" type="s"/>
    </signal>
  </interface>
</node>`;

const PK = 'org.freedesktop.PackageKit';
const TRANSACTION = `${PK}.Transaction`;
const INSTALLED = 1 << 2; // PkFilterEnum
const SIMULATE = 1 << 2; // PkTransactionFlagEnum
const INFO_INSTALLED = 1;
const REMOVAL_INFO = new Set([13, 15, 28, 29]); // removing, obsoleting, remove, obsolete
const EXIT_SUCCESS = 1;
const CANCELLED_EXITS = new Set([3, 9]);
const CANCELLED_ERRORS = new Set([17, 48, 65]); // cancelled, not-authorized, cancelled-priority
const PROTECTED_ERROR = 20;
const DBUS_UNINSTALL_COOLDOWN = 3 * GLib.USEC_PER_SEC;
let dbusUninstallCooldownUntil = 0;
let fakeBackendLogged = false;
let enabledFeature = null;
let activeRemoval = null;
let pendingRemovalResult = null;

export function stopAppUninstall() {
    pendingRemovalResult = null;
    if (!activeRemoval)
        return;
    activeRemoval.discardResult = true;
    if (!activeRemoval.committed)
        activeRemoval.cancellable.cancel();
}

class UninstallCancelled extends Error {}

function checkCancelled(cancellable) {
    if (cancellable.is_cancelled())
        throw new UninstallCancelled();
}

// Spec 78 Rev 5: a failed uninstall plays the theme's error sound, like a system error alert.
function playErrorSound() {
    global.display.get_sound_player().play_from_theme(themeSound('dialog-error', 'dialog-warning'),
        'App uninstall failed', null);
}

function shortReason(message, fallback) {
    const reason = message?.trim().replace(/^GDBus\.Error:[^:]+:\s*|^error:\s*/i, '')
        .replace(/\s+/g, ' ');
    return reason?.length > 160 ? `${reason.slice(0, 157)}…` : reason || fallback;
}

function busCall(bus, destination, path, iface, method, args, cancellable = null) {
    return new Promise((resolve, reject) => {
        bus.call(destination, path, iface, method, args, null, Gio.DBusCallFlags.NONE, 30_000, cancellable, (_bus, result) => {
            try {
                resolve(bus.call_finish(result).deep_unpack());
            } catch (error) {
                reject(error);
            }
        });
    });
}

async function packageTransaction(method, args, cancellable, commit = null) {
    const bus = await new Promise((resolve, reject) => {
        Gio.bus_get(Gio.BusType.SYSTEM, cancellable, (_source, result) => {
            try {
                resolve(Gio.bus_get_finish(result));
            } catch (error) {
                reject(error);
            }
        });
    });
    checkCancelled(cancellable);
    // Keep the reply even if disabled while CreateTransaction is in flight, so we can cancel it.
    const [path] = await busCall(bus, PK, '/org/freedesktop/PackageKit', PK, 'CreateTransaction', null);
    let signals, watcher, cancelId, finished = false;
    const call = (name, parameters) => busCall(bus, PK, path, TRANSACTION, name, parameters, cancellable);
    try {
        checkCancelled(cancellable);
        return await new Promise((resolve, reject) => {
            const packages = [];
            let failureCode, failureDetails;
            signals = bus.signal_subscribe(PK, TRANSACTION, null, path, null, Gio.DBusSignalFlags.NONE,
                (_bus, _sender, _path, _iface, signal, params) => {
                    const values = params.deep_unpack();
                    switch (signal) {
                    case 'Package':
                        packages.push(values);
                        break;
                    case 'Packages':
                        packages.push(...values[0]);
                        break;
                    case 'ErrorCode':
                        [failureCode, failureDetails] = values;
                        break;
                    case 'Finished':
                        finished = true;
                        if (CANCELLED_EXITS.has(values[0]) || CANCELLED_ERRORS.has(failureCode))
                            reject(new UninstallCancelled());
                        else if (failureCode === PROTECTED_ERROR)
                            reject(new Error('A protected system package would be removed.'));
                        else if (values[0] === EXIT_SUCCESS)
                            resolve(packages);
                        else
                            reject(new Error(shortReason(failureDetails, 'PackageKit could not complete the request.')));
                        break;
                    case 'Destroy':
                        reject(new Error('The PackageKit transaction ended unexpectedly.'));
                        break;
                    }
                });
            watcher = Gio.bus_watch_name_on_connection(bus, PK, Gio.BusNameWatcherFlags.NONE, null,
                () => reject(new Error('PackageKit became unavailable.')));
            cancelId = cancellable.connect_after('cancelled', () => reject(new UninstallCancelled()));
            const start = async () => {
                if (commit) {
                    try {
                        await call('SetHints', new GLib.Variant('(as)', [['interactive=true']]));
                    } catch (error) {
                        if (!error.matches(Gio.DBusError, Gio.DBusError.INVALID_ARGS))
                            throw error;
                        await call('SetHints', new GLib.Variant('(a{sv})', [{interactive: new GLib.Variant('b', true)}]));
                    }
                }
                checkCancelled(cancellable);
                // Once submitted, PackageKit can start changing the system before its reply.
                commit?.();
                await call(method, args);
            };
            start().catch(error => {
                if (cancellable.is_cancelled())
                    return; // The cancellation handler already settled the promise.
                const remoteError = error.matches ? Gio.DBusError.get_remote_error(error) : null;
                if (commit && /\.(?:Cancelled|Canceled)$/.test(remoteError ?? ''))
                    reject(new UninstallCancelled());
                else
                    reject(error);
            });
        });
    } finally {
        if (cancelId)
            GObject.signal_handler_disconnect(cancellable, cancelId);
        if (signals)
            bus.signal_unsubscribe(signals);
        if (watcher)
            Gio.bus_unwatch_name(watcher);
        if (!finished)
            busCall(bus, PK, path, TRANSACTION, 'Cancel', null).catch(() => {});
    }
}

// The fourth PackageKit ID field describes the repository. It can differ
// between a search result and the same package in the removal transaction.
function packageIdentity(id) {
    return id.split(';', 3).join(';');
}

async function preparePackage(path, cancellable) {
    const found = await packageTransaction('SearchFiles', new GLib.Variant('(tas)', [INSTALLED, [path]]), cancellable);
    const installed = new Map(found.filter(([info]) => info === INFO_INSTALLED).map(([, id]) => [packageIdentity(id), id]));
    if (installed.size !== 1)
        throw new Error(installed.size ? 'More than one system package owns this app.' : 'No installed package owns this app.');
    const [id] = installed.values();
    checkProtectedPackages([id]);
    const simulated = await packageTransaction('RemovePackages',
        new GLib.Variant('(tasbb)', [SIMULATE, [id], true, false]), cancellable);
    const removals = new Set(simulated.filter(([info]) => REMOVAL_INFO.has(info)).map(([, id]) => packageIdentity(id)));
    if (!removals.delete(packageIdentity(id)))
        throw new Error('PackageKit did not provide a removal plan.');
    return {id, extras: [...removals].sort()};
}

function checkProtectedPackages(ids) {
    const name = protectedPackage(ids);
    if (name)
        throw new Error(`Removing this app would remove the protected system package ${name}.`);
}

async function removeFlatpak(target, deleteData, cancellable, commit) {
    checkCancelled(cancellable);
    const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_PIPE});
    launcher.setenv('LC_ALL', 'C', true);
    // Uninstall the installed ref directly, even if its origin has been removed.
    const proc = launcher.spawnv(['flatpak', 'uninstall', '--noninteractive',
        target.kind === 'flatpak-user' ? '--user' : '--system', ...(deleteData ? ['--delete-data'] : []), target.ref]);
    // The subprocess does not expose a safe cancellation point once launched.
    commit();
    const [, , stderr] = await new Promise((resolve, reject) => {
        proc.communicate_utf8_async(null, null, (_proc, result) => {
            try {
                resolve(proc.communicate_utf8_finish(result));
            } catch (error) {
                reject(error);
            }
        });
    });
    if (!proc.get_successful()) {
        if (target.kind === 'flatpak-system' &&
            /Flatpak system operation \w+ not allowed for user|authorization.*cancel(?:l)?ed/i.test(stderr ?? ''))
            throw new UninstallCancelled();
        const lines = (stderr ?? '').split('\n').map(line => line.trim()).filter(Boolean);
        const reason = lines.findLast(line => /^error:/i.test(line)) ?? lines.at(-1);
        throw new Error(shortReason(reason, 'Flatpak could not remove the app.'));
    }
}

class FakeBackend {
    constructor() {
        this.apps = new Map((GLib.getenv('ANDROMEDA_UNINSTALL_FAKE_APPS') ?? '').split(',').map(entry => entry.split(':')));
        this.result = GLib.getenv('ANDROMEDA_UNINSTALL_FAKE_RESULT') ?? 'success';
        this.extras = (GLib.getenv('ANDROMEDA_UNINSTALL_FAKE_EXTRA_PACKAGES') ?? '').split(',').filter(Boolean);
        this.removed = new Map();
    }

    target(appId, info) {
        const kind = this.apps.get(appId);
        if (['flatpak-user', 'flatpak-system', 'package'].includes(kind))
            return this.removed.has(appId) ? null : {kind, id: appId.replace(/\.desktop$/, '')};
        const target = classifyAppUninstall(info);
        return target?.kind === 'web-app' ? target : null;
    }

    async prepare(target, cancellable) {
        checkCancelled(cancellable);
        return {id: target.id, extras: [...this.extras]};
    }

    async remove(target, _plan, deleteData, cancellable, commit) {
        checkCancelled(cancellable);
        if (this.result === 'cancel')
            throw new UninstallCancelled();
        if (this.result !== 'success')
            throw new Error('The removal failed.');
        commit();
        this.removed.set(target.appId, {kind: target.kind, deleteData});
    }

    openWebApp(target) {
        this.openedWebApp = target.path;
    }
}

const realBackend = {
    prepare: (target, cancellable) => preparePackage(target.path, cancellable),
    openWebApp({entry}) {
        // Chromium launchers can omit this key, which Gio needs to request an activation token.
        entry.set_boolean('Desktop Entry', 'StartupNotify', true);
        const info = GioUnix.DesktopAppInfo.new_from_keyfile(entry);
        if (!info?.launch([], global.create_app_launch_context(global.get_current_time(), -1)))
            throw new Error('The browser could not be started.');
    },
    remove(target, plan, deleteData, cancellable, commit) {
        if (target.kind !== 'package')
            return removeFlatpak(target, deleteData, cancellable, commit);
        return packageTransaction('RemovePackages',
            new GLib.Variant('(tasbb)', [0, [plan.id], plan.extras.length > 0, false]), cancellable, commit);
    },
};

function isRunning(app) {
    return app.state !== Shell.AppState.STOPPED;
}

function sameInstallation(current, target) {
    if (current?.kind !== target.kind || current.id !== target.id)
        return false;
    if (target.kind === 'web-app')
        return current.binary === target.binary && current.profile === target.profile;
    return current.root === target.root && current.ref === target.ref;
}

function sameTarget(current, target) {
    return sameInstallation(current, target) && current.path === target.path && current.overridePath === target.overridePath;
}

async function quitApps(appSystem, getRunningApps, cancellable) {
    checkCancelled(cancellable);
    if (!getRunningApps().length)
        return;
    const requested = new Set();
    let stateId, cancelId, timeoutId;
    try {
        await new Promise((resolve, reject) => {
            const update = (_system, changed) => {
                if (cancellable.is_cancelled())
                    return;
                if (changed && !isRunning(changed))
                    requested.delete(changed);
                const running = getRunningApps();
                if (!running.length) {
                    resolve();
                    return;
                }
                for (const app of running) {
                    if (app.state === Shell.AppState.RUNNING && !requested.has(app)) {
                        requested.add(app);
                        app.request_quit();
                    }
                }
            };
            stateId = appSystem.connect('app-state-changed', update);
            cancelId = cancellable.connect_after('cancelled', () => reject(new UninstallCancelled()));
            timeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 10_000, () => {
                timeoutId = 0;
                reject(new Error('The app is still running.'));
                return GLib.SOURCE_REMOVE;
            });
            update();
        });
    } finally {
        if (stateId)
            appSystem.disconnect(stateId);
        if (cancelId)
            GObject.signal_handler_disconnect(cancellable, cancelId);
        if (timeoutId)
            GLib.source_remove(timeoutId);
    }
}

function label(text, style = 'message-dialog-description') {
    const actor = new St.Label({text, style_class: style});
    actor.clutter_text.line_wrap = true;
    actor.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
    actor.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
    return actor;
}

const UninstallDialog = GObject.registerClass(
class UninstallDialog extends ModalDialog.ModalDialog {
    _init(app, text, confirm, cancel, simulated) {
        super._init({styleClass: 'andromeda-dialog'});
        const surface = this.dialogLayout._dialog;
        surface.add_style_class_name('andromeda-app-uninstall');
        addDialogShadow(surface);
        this._lightbox._radialEffect = false;
        this._lightbox._fadeFactor = 0.38;
        this._lightbox.style = 'background-color: black;';
        const radial = this._lightbox.get_effect('radial');
        if (radial)
            radial.enabled = false;

        this._content = new Dialog.MessageDialogContent({title: text.title, description: text.body});
        this._content.add_accessible_state(Atk.StateType.VERTICAL);
        for (const item of this._content.get_children()) {
            item.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
            item.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
            item.clutter_text.line_wrap = true;
        }
        this.contentLayout.add_child(this._content);
        this._content.insert_child_at_index(liveAppIcon(app, 32), 0);
        this._running = label(text.running);
        this._running.visible = !!text.running;
        this._content.add_child(this._running);
        if (simulated)
            this._content.add_child(label('Test mode: nothing is removed'));
        if (text.dataSubtitle) {
            this._data = new CheckBox('Also delete app data');
            const heading = this._data.getLabelActor();
            heading.clutter_text.line_wrap = true;
            heading.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
            heading.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
            const column = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL,
                x_expand: true, y_align: Clutter.ActorAlign.CENTER, style_class: 'andromeda-app-uninstall-data'});
            column.add_accessible_state(Atk.StateType.VERTICAL);
            const row = heading.get_parent();
            row.add_accessible_state(Atk.StateType.HORIZONTAL);
            row.remove_child(heading);
            column.add_child(heading);
            this._dataSubtitle = label('');
            column.add_child(this._dataSubtitle);
            row.add_child(column);
            this._content.add_child(this._data);
            this.setDataOption(text);
        }

        this._progress = new St.BoxLayout({style_class: 'andromeda-app-uninstall-progress', visible: false});
        this._progress.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._spinner = new Animation.Spinner(18, {hideOnStop: true});
        this._spinner.y_align = Clutter.ActorAlign.CENTER;
        this._progress.add_child(this._spinner);
        this._status = label('');
        this._progress.add_child(this._status);
        this._content.add_child(this._progress);
        this._error = label('', 'prompt-dialog-error-label');
        this._error.hide();
        this._content.add_child(this._error);

        if (text.openButton) {
            this._removeButton = this.addButton({label: text.openButton, default: true, action: confirm});
            this.connect('key-press-event', (_actor, event) => {
                if (event.get_key_symbol() !== Clutter.KEY_Escape)
                    return Clutter.EVENT_PROPAGATE;
                cancel();
                return Clutter.EVENT_STOP;
            });
        } else {
            this._cancelButton = this.addButton({label: 'Cancel', key: Clutter.KEY_Escape, default: true, action: cancel});
            this._removeButton = this.addButton({label: 'Uninstall',
                action: () => confirm(this._data?.checked === true && this._dataAllowed)});
            this._removeButton.add_style_class_name('destructive-action');
        }
        this.buttonLayout.layout_manager.homogeneous = false;
        const theme = St.ThemeContext.get_for_stage(global.stage);
        const spaceButtons = () => { this.buttonLayout.layout_manager.spacing = 8 * theme.scale_factor; };
        theme.connectObject('notify::scale-factor', spaceButtons, this);
        spaceButtons();
        this.buttonLayout.x_align = Clutter.ActorAlign.END;
        for (const button of this.buttonLayout.get_children()) {
            button.x_expand = false;
            button.y_expand = false;
        }
    }

    setRunning(text) {
        this._running.text = text;
        this._running.visible = !!text;
    }

    setAppText({title, body, running}) {
        this._content.title = title;
        this._content.description = body;
        this.setRunning(running);
    }

    setPlan(plan) {
        const {owner, extras} = packageRemovalText(plan);
        if (!this._packageOwner) {
            this._packageOwner = label(owner);
            this._content.insert_child_above(this._packageOwner, this._running);
            this._extras = label('');
            const list = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL});
            list.add_accessible_state(Atk.StateType.VERTICAL);
            list.add_child(this._extras);
            this._planScroll = new St.ScrollView({child: list, reactive: true, can_focus: true, overlay_scrollbars: true,
                accessible_name: 'Additional packages', style_class: 'andromeda-app-uninstall-plan',
                hscrollbar_policy: St.PolicyType.NEVER, vscrollbar_policy: St.PolicyType.AUTOMATIC,
                style: 'max-height: 160px;'});
            this._planScroll.connect('key-press-event', (scroll, event) => this._scrollPlan(scroll, event));
            this._content.insert_child_above(this._planScroll, this._packageOwner);
        }
        this._packageOwner.text = owner;
        this._extras.text = extras;
        this._planScroll.visible = !!extras;
    }

    _scrollPlan(scroll, event) {
        const adjustment = scroll.vadjustment;
        const {lower, upper, page_size: page, step_increment: step} = adjustment;
        const end = upper - page;
        let value = adjustment.value;
        switch (event.get_key_symbol()) {
        case Clutter.KEY_Up: value -= step; break;
        case Clutter.KEY_Down: value += step; break;
        case Clutter.KEY_Page_Up: value -= page; break;
        case Clutter.KEY_Page_Down: value += page; break;
        case Clutter.KEY_Home: value = lower; break;
        case Clutter.KEY_End: value = end; break;
        default: return Clutter.EVENT_PROPAGATE;
        }
        adjustment.value = Math.max(lower, Math.min(value, end));
        return Clutter.EVENT_STOP;
    }

    setDataOption({dataSubtitle, dataAllowed}) {
        this._dataSubtitle.text = dataSubtitle;
        this._dataAllowed = dataAllowed;
        if (!dataAllowed)
            this._data.checked = false;
    }

    setStatus(status, busy, ready) {
        this._status.text = status;
        this._progress.visible = !!status;
        if (status)
            this._spinner.play();
        else
            this._spinner.stop();
        if (this._cancelButton) {
            this._cancelButton.set_reactive(!busy);
            this._cancelButton.can_focus = !busy;
        }
        this._removeButton.set_reactive(ready);
        this._removeButton.can_focus = ready;
        this._removeButton.opacity = ready ? 255 : 128;
        if (this._data) {
            const dataReady = !busy && this._dataAllowed;
            this._data.set_reactive(dataReady);
            this._data.can_focus = dataReady;
        }
    }

    setError(message) {
        this._error.text = message;
        this._error.visible = !!message;
    }
});

export class AppUninstallFeature {
    constructor(extension) {
        this._extension = extension;
        this._settingsTitle = extension.metadata.name;
    }

    enable() {
        this._appSystem = Shell.AppSystem.get_default();
        this._favorites = AppFavorites.getAppFavorites();
        this._parentalControls = ParentalControlsManager.getDefault();
        this._backend = GLib.getenv('ANDROMEDA_UNINSTALL_FAKE') === '1' ? new FakeBackend() : realBackend;
        if (this._backend instanceof FakeBackend && !fakeBackendLogged) {
            fakeBackendLogged = true;
            console.warn('Andromeda app uninstall is in test mode. No apps will be removed.');
        }
        const bus = Gio.DBus.session;
        this._dbus = Gio.DBusExportedObject.wrapJSObject(INTERFACE, {
            CanUninstall: appId => {
                const kind = this.uninstallKind(appId, true);
                return [kind !== 'none', kind];
            },
            Uninstall: appId => this.requestUninstall(appId, true),
            GetAppStateAsync: (args, invocation) => this._withInstalledApp(args, invocation, app =>
                new GLib.Variant('(bbbbbbb)', [
                    appMenuRunning(app, this._settingsTitle),
                    this._favorites.isFavorite(app.get_id()),
                    appIsCustomized(app),
                    !!this._target(app, true),
                    canOpenAppWindow(app, this._settingsTitle),
                    canShowAppDetails(),
                    canFavoriteApp(app, this._parentalControls),
                ])),
            NewWindowAsync: (args, invocation) => this._withInstalledApp(args, invocation,
                app => newAppWindow(app, this._settingsTitle)),
            CloseAppAsync: (args, invocation) => this._withInstalledApp(args, invocation,
                app => closeApp(app, this._settingsTitle)),
            ShowDetailsAsync: (args, invocation) => this._withInstalledApp(args, invocation, showAppDetails),
            SetFavoriteAsync: (args, invocation) => this._withInstalledApp(args, invocation,
                (app, on) => {
                    if (!canFavoriteApp(app, this._parentalControls))
                        throw new Error('Taskbar favorites cannot be changed for this app.');
                    if (on !== this._favorites.isFavorite(app.get_id()))
                        saveFavorite(global.settings, this._favorites, app, on ? -1 : null);
                }),
        });
        this._dbus.export(bus, OBJECT_PATH);
        this._owner = Gio.bus_own_name_on_connection(bus, BUS_NAME, Gio.BusNameOwnerFlags.NONE, null, null);

        this._windowParents = new WindowParentWatch(() => this._queueRunningState());
        this._runningState = this._readRunningState();
        this._favoriteState = this._readFavoriteState();
        this._customizedState = this._readCustomizedState();
        this._appSystem.connectObject('app-state-changed', () => this._queueRunningState(),
            'installed-changed', () => {
                this._customizedState = this._syncAppState(this._customizedState, this._readCustomizedState());
                this._queueRunningState();
            }, this);
        this._favorites.connectObject('changed', () => {
            this._favoriteState = this._syncAppState(this._favoriteState, this._readFavoriteState());
        }, this);
        const refreshEligibility = () => {
            for (const info of this._appSystem.get_installed())
                this._emitAppStateChanged(info.get_id());
        };
        global.settings.connectObject('writable-changed::favorite-apps', refreshEligibility, this);
        this._parentalControls.connectObject('app-filter-changed', refreshEligibility, this);

        // Running presentation also depends on window parenting and the prefs window title.
        this._windows = new Set();
        for (const window of global.display.list_all_windows())
            this._watchAppWindow(window);
        global.display.connectObject('window-created', (_display, window) => {
            this._watchAppWindow(window);
            this._queueRunningState();
        }, this);
        enabledFeature = this;
        if (pendingRemovalResult) {
            const result = pendingRemovalResult;
            pendingRemovalResult = null;
            this._reportRemoval(result);
        }
    }

    _withInstalledApp([id, ...args], invocation, action) {
        try {
            const app = this._appSystem?.lookup_app(id);
            if (!hasDesktopEntry(app)) {
                invocation.return_dbus_error('org.freedesktop.DBus.Error.InvalidArgs', 'Unknown installed app');
                return;
            }
            invocation.return_value(action(app, ...args) ?? null);
        } catch (error) {
            invocation.return_dbus_error('org.freedesktop.DBus.Error.Failed', error?.message ?? String(error));
        }
    }

    _readRunningState() {
        const settings = this._appSystem.lookup_app(SETTINGS_APP_ID);
        const running = [...this._appSystem.get_running(), ...(settings ? [settings] : [])];
        return new Map(running.filter(app => app.get_app_info() && appMenuRunning(app, this._settingsTitle))
            .map(app => [app.get_id(), true]));
    }

    _readFavoriteState() {
        return new Map(this._favorites.getFavorites().map(app => [app.get_id(), true]));
    }

    _readCustomizedState() {
        return new Map(this._appSystem.get_installed().filter(appIsCustomized)
            .map(info => [info.get_id(), JSON.stringify([info.get_name(), info.get_icon()?.to_string()])]));
    }

    _syncAppState(previous, current) {
        for (const id of new Set([...previous.keys(), ...current.keys()])) {
            if (previous.get(id) !== current.get(id))
                this._emitAppStateChanged(id);
        }
        return current;
    }

    _emitAppStateChanged(id) {
        this._dbus.emit_signal('AppStateChanged', new GLib.Variant('(s)', [id]));
    }

    _queueRunningState() {
        if (this._runningIdleId)
            return;
        this._runningIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._runningIdleId = 0;
            this._runningState = this._syncAppState(this._runningState, this._readRunningState());
            return GLib.SOURCE_REMOVE;
        });
    }

    _watchAppWindow(window) {
        this._windows.add(window);
        this._windowParents.watch(window);
        let wasSettings = window.get_title() === this._settingsTitle;
        window.connectObject('notify::title', () => {
            const isSettings = window.get_title() === this._settingsTitle;
            if (wasSettings !== isSettings)
                this._queueRunningState();
            wasSettings = isSettings;
        }, 'unmanaged', () => {
            window.disconnectObject(this);
            this._windows.delete(window);
            this._queueRunningState();
        }, this);
    }

    _target(app, fromBus = false) {
        const appId = app?.get_id();
        const info = app?.get_app_info();
        if (!this._backend || !appId || app.is_window_backed() || !info?.get_filename?.() || isProtectedApp(appId))
            return null;
        if (fromBus && !info.should_show())
            return null;
        const target = this._backend === realBackend
            ? classifyAppUninstall(info)
            : this._backend.target(appId, info);
        return target && {...target, appId};
    }

    uninstallKind(appId, fromBus = false) {
        return this._target(this._appSystem?.lookup_app(appId), fromBus)?.kind ?? 'none';
    }

    requestUninstall(appId, fromBus = false) {
        if (this._idleId || this._request || activeRemoval ||
            fromBus && GLib.get_monotonic_time() < dbusUninstallCooldownUntil ||
            this.uninstallKind(appId, fromBus) === 'none')
            return;
        // Menu activation finishes dropping its grab before the dialog takes one.
        this._idleId = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            this._idleId = 0;
            this._open(appId, fromBus).catch(error => logError(error, 'Opening the app uninstall dialog'));
            return GLib.SOURCE_REMOVE;
        });
    }

    async _prepare(target, cancellable) {
        const plan = await this._backend.prepare(target, cancellable);
        checkCancelled(cancellable);
        checkProtectedPackages([plan.id, ...plan.extras]);
        return plan;
    }

    _runningApps(app, target) {
        const running = isRunning(app);
        if (target.kind === 'package')
            return running ? [app] : [];
        const apps = new Set(this._appSystem.get_running());
        if (running)
            apps.add(app);
        return [...apps].filter(candidate => sameInstallation(this._target(candidate), target));
    }

    async _open(appId, fromBus) {
        const app = this._appSystem.lookup_app(appId);
        const target = this._target(app, fromBus);
        if (!target)
            return;
        const webApp = target.kind === 'web-app';
        let launcherName = target.sourceName ?? app.get_name();
        let customName = target.customName;
        const flatpakId = target.kind.startsWith('flatpak-') ? target.id : null;
        const mainId = flatpakId && `${flatpakId}.desktop`;
        let name = target.desktopDir
            ? GioUnix.DesktopAppInfo.new_from_filename(`${target.desktopDir}/${mainId}`)?.get_name() || flatpakId
            : launcherName;
        const dataState = flatpakId ? flatpakDataState(target) : 'unshared';
        const getText = () => uninstallText(name, {
            running: this._runningApps(app, target).length > 0,
            flatpakId, dataState, customName, launcherName: flatpakId && target.appId !== mainId ? launcherName : null,
        });
        const cancellable = new Gio.Cancellable();
        const request = {app, target, name, cancellable, fromBus, ready: target.kind !== 'package', busy: false};
        const dialog = new UninstallDialog(app, webApp ? webAppText(name, target) : getText(),
            deleteData => this._confirm(request, deleteData),
            () => { if (!request.busy) this._cancel(request); }, this._backend instanceof FakeBackend);
        request.dialog = dialog;
        this._request = request;
        dialog.connect('destroy', () => {
            if (this._request === request)
                this._request = null;
            request.dialog = null;
            cancellable.cancel();
        });
        if (!webApp) {
            // Web apps have no running state here and hand off to the browser.
            this._appSystem.connectObject('app-state-changed', () => {
                if (!cancellable.is_cancelled())
                    dialog.setRunning(getText().running);
            }, 'installed-changed', () => {
                if (cancellable.is_cancelled())
                    return;
                const nextApp = this._appSystem.lookup_app(appId);
                const current = this._target(nextApp);
                if (!sameTarget(current, target))
                    return;
                const nextName = current.sourceName ?? nextApp.get_name();
                if (nextName === launcherName && current.customName === customName)
                    return;
                launcherName = nextName;
                customName = current.customName;
                if (!target.desktopDir)
                    request.name = name = launcherName;
                dialog.setAppText(getText());
            }, dialog);
        }
        dialog.setStatus(request.ready ? '' : 'Checking what will be removed…', false, request.ready);
        if (!dialog.open()) {
            dialog.destroy();
            return;
        }
        if (request.ready)
            return;
        try {
            request.plan = await this._prepare(target, cancellable);
            request.ready = true;
            dialog.setPlan(request.plan);
            dialog.setStatus('', false, true);
        } catch (error) {
            if (!cancellable.is_cancelled())
                this._handleFailure(request, error);
        }
    }

    _checkTarget(request) {
        const {target} = request;
        const app = this._appSystem.lookup_app(target.appId);
        const current = this._target(app, request.fromBus);
        if (!sameTarget(current, target)) {
            request.ready = false;
            throw new Error('The app installation changed.');
        }
        return {app, target: current};
    }

    async _confirm(request, deleteData) {
        if (this._request !== request || !request.ready || request.busy || request.cancellable.is_cancelled())
            return;
        const {app, target, name, cancellable, dialog} = request;
        request.busy = true;
        dialog.setError('');
        try {
            const {target: current} = this._checkTarget(request);
            if (target.kind === 'web-app') {
                this._backend.openWebApp(current);
                this._close(request);
                return;
            }
            dialog.setStatus('Uninstalling…', true, false);
            await quitApps(this._appSystem, () => this._runningApps(app, target), cancellable);
            checkCancelled(cancellable);
            const {app: currentApp} = this._checkTarget(request);
            if (target.kind === 'package') {
                const plan = await this._prepare(target, cancellable);
                if (plan.id !== request.plan.id || JSON.stringify(plan.extras) !== JSON.stringify(request.plan.extras)) {
                    request.plan = plan;
                    dialog.setPlan(plan);
                    throw new Error('The packages to remove changed. Review the list and try again.');
                }
            }
            if (isRunning(currentApp) || this._runningApps(app, target).length)
                throw new Error('The app is still running.');
            if (target.kind.startsWith('flatpak-')) {
                const data = uninstallText(name, {flatpakId: target.id, dataState: flatpakDataState(target)});
                dialog.setDataOption(data);
                deleteData = deleteData && data.dataAllowed;
            }
            await this._remove(request, deleteData);
        } catch (error) {
            if (!cancellable.is_cancelled())
                this._handleFailure(request, error);
        }
    }

    async _remove(request, deleteData) {
        const {target, name} = request;
        const backend = this._backend;
        const result = {appId: target.appId, name, simulated: backend instanceof FakeBackend};
        const removal = activeRemoval = {cancellable: new Gio.Cancellable(), committed: false, discardResult: false};
        try {
            // A confirmed backend operation owns its lifetime after the dialog closes.
            await backend.remove(target, request.plan, deleteData, removal.cancellable, () => { removal.committed = true; });
            try {
                removeCustomOverride(target);
            } catch (error) {
                logError(error, 'Removing the app customization after uninstall');
            }
            try {
                this._extension._features?.get('notification-retention')?.removeApp(target.appId);
            } catch (error) {
                logError(error, 'Removing notifications after uninstall');
            }
        } catch (error) {
            result.error = error;
        } finally {
            activeRemoval = null;
        }
        if (removal.discardResult)
            return;
        if (result.error instanceof UninstallCancelled) {
            this._cancel(request);
            return;
        }
        if (request.dialog) {
            if (result.error) {
                this._handleFailure(request, result.error);
                return;
            }
            this._close(request);
        }
        if (enabledFeature)
            enabledFeature._reportRemoval(result);
        else
            pendingRemovalResult = result;
    }

    _cancel(request) {
        this._startCooldown(request);
        if (request.dialog)
            this._close(request);
    }

    _startCooldown(request) {
        if (request.fromBus)
            dbusUninstallCooldownUntil = GLib.get_monotonic_time() + DBUS_UNINSTALL_COOLDOWN;
    }

    _reportRemoval({appId, name, simulated, error}) {
        if (error) {
            this._notify(`Couldn't uninstall ${name}`, shortReason(error.message, 'The removal failed.'));
            playErrorSound();
        } else {
            this._notify(simulated ? `Simulated uninstall of ${name}` : `${name} was uninstalled`);
            global.display.get_sound_player().play_from_theme('trash-empty', 'App uninstalled', null);
            this._dbus.emit_signal('Uninstalled', new GLib.Variant('(s)', [appId]));
        }
    }

    _handleFailure(request, error) {
        if (error instanceof UninstallCancelled) {
            this._cancel(request);
            return;
        }
        request.busy = false;
        playErrorSound();
        request.dialog.setStatus('', false, request.ready);
        if (request.target.kind === 'web-app') {
            const reason = shortReason(error.message, 'The browser could not be started.');
            request.dialog.setError(`Couldn't open ${request.target.browserName}: ${reason}`);
        } else {
            const reason = shortReason(error.message, 'The removal failed.');
            request.dialog.setError(`Couldn't uninstall ${request.name}: ${reason}`);
        }
    }

    _close(request) {
        request.cancellable.cancel();
        request.dialog.close();
    }

    _notify(title, body = '') {
        if (!this._source) {
            const source = this._source = new MessageTray.Source({title: 'Andromeda', iconName: 'user-trash-symbolic'});
            source.connect('destroy', () => { this._source = null; });
            Main.messageTray.add(source);
        }
        const notification = new MessageTray.Notification({source: this._source, title, body, isTransient: true});
        // Spec 78 Rev 4: the trash sound is the only uninstall sound, so no notification chime.
        notification._andromedaSilent = true;
        this._source.addNotification(notification);
    }

    disable() {
        if (enabledFeature === this)
            enabledFeature = null;
        global.display.disconnectObject(this);
        global.settings.disconnectObject(this);
        this._appSystem?.disconnectObject(this);
        this._favorites?.disconnectObject(this);
        this._parentalControls?.disconnectObject(this);
        this._parentalControls = null;
        this._windowParents?.destroy();
        this._windowParents = null;
        for (const window of this._windows ?? [])
            window.disconnectObject(this);
        this._windows = null;
        if (this._runningIdleId)
            GLib.source_remove(this._runningIdleId);
        this._runningIdleId = 0;
        this._runningState = this._favoriteState = this._customizedState = this._favorites = null;
        if (this._idleId)
            GLib.source_remove(this._idleId);
        this._idleId = 0;
        const request = this._request;
        if (request) {
            // A running removal applies the cooldown when its backend reports cancellation.
            if (!activeRemoval && !request.cancellable.is_cancelled())
                this._startCooldown(request);
            request.dialog.popModal();
            request.dialog.destroy();
        }
        this._source?.destroy();
        if (this._owner)
            Gio.bus_unown_name(this._owner);
        this._owner = 0;
        this._dbus?.unexport();
        this._dbus = this._appSystem = this._backend = null;
    }
}
