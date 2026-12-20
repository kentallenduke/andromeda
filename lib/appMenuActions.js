import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {isHiddenPlayerWindow} from './hiddenWindows.js';

export const SETTINGS_APP_ID = 'org.gnome.Andromeda.Settings.desktop';
export const EXTENSIONS_APP_ID = 'org.gnome.Shell.Extensions.desktop';

export function getWindowApp(window, settingsTitle) {
    if (!window || isHiddenPlayerWindow(window))
        return null;
    const app = Shell.WindowTracker.get_default().get_window_app(window);
    if (settingsTitle && app?.get_id() === EXTENSIONS_APP_ID && window.get_title() === settingsTitle)
        return Shell.AppSystem.get_default().lookup_app(SETTINGS_APP_ID) ?? app;
    return app;
}

export function appWindows(app, workspace, settingsTitle, includeSkipped = false) {
    const id = app.get_id();
    let windows = app.get_windows();
    if (settingsTitle && id === SETTINGS_APP_ID)
        windows = [...windows, ...(Shell.AppSystem.get_default().lookup_app(EXTENSIONS_APP_ID)?.get_windows() ?? [])];
    if (settingsTitle && [SETTINGS_APP_ID, EXTENSIONS_APP_ID].includes(id))
        windows = windows.filter(window => getWindowApp(window, settingsTitle)?.get_id() === id);
    return windows.filter(window => !isHiddenPlayerWindow(window) && (includeSkipped || !window.skip_taskbar) &&
        (!workspace || window.located_on_workspace(workspace)));
}

// The installed entry may have been replaced while the old Shell.App still owns windows.
function runningAppInstance(app, system = Shell.AppSystem.get_default()) {
    if (!app || app.state === Shell.AppState.RUNNING)
        return app;
    return system.get_running().find(running => running.get_id() === app.get_id()) ?? app;
}

function closeByWindow(app) {
    // Our preferences window belongs to Extensions. Leave hidden player windows alone.
    return app.get_id() === SETTINGS_APP_ID || app.get_windows().some(isHiddenPlayerWindow);
}

function isMenuRunning(app, settingsTitle) {
    if (!app)
        return false;
    return closeByWindow(app) ? appWindows(app, null, settingsTitle).length > 0
        : app.state === Shell.AppState.RUNNING;
}

export function appMenuRunning(app, settingsTitle) {
    return isMenuRunning(runningAppInstance(app), settingsTitle);
}

export function closeApp(app, settingsTitle) {
    const running = runningAppInstance(app);
    if (closeByWindow(running)) {
        const time = global.get_current_time();
        for (const window of appWindows(running, null, settingsTitle))
            window.delete(time);
    } else {
        running.request_quit();
    }
}

function hasNewWindowAction(app) {
    return app.get_app_info()?.list_actions().includes('new-window') ?? false;
}

export function canOpenAppWindow(app, settingsTitle) {
    const running = runningAppInstance(app);
    return isMenuRunning(running, settingsTitle) &&
        (hasNewWindowAction(app) || (running.state === Shell.AppState.RUNNING && running.can_open_new_window()));
}

export function newAppWindow(app, settingsTitle, workspace = -1) {
    if (!canOpenAppWindow(app, settingsTitle))
        throw new Error('The app cannot open a new window.');
    if (hasNewWindowAction(app))
        app.launch_action('new-window', global.get_current_time(), workspace);
    else
        runningAppInstance(app).open_new_window(workspace);
    Main.overview.hide();
}

export function hasDesktopEntry(app) {
    return !!app?.get_app_info() && !app.is_window_backed();
}

export function canFavoriteApp(app, parentalControls) {
    return hasDesktopEntry(app) && global.settings.is_writable('favorite-apps') &&
        parentalControls.shouldShowApp(app.get_app_info());
}

function activateGtkAction(destination, path, action, args, onError) {
    Gio.DBus.session.call(destination, path, 'org.gtk.Actions', 'Activate',
        new GLib.Variant('(sava{sv})', [action, [new GLib.Variant('(ss)', args)], {}]),
        null, Gio.DBusCallFlags.NONE, -1, null, (connection, result) => {
            try {
                connection.call_finish(result);
            } catch (error) {
                onError(error);
            }
        });
}

export function canShowAppDetails() {
    return !!Shell.AppSystem.get_default().lookup_app('org.gnome.Software.desktop');
}

export function showAppDetails(app) {
    if (!canShowAppDetails())
        throw new Error('GNOME Software is not installed.');
    activateGtkAction('org.gnome.Software', '/org/gnome/Software', 'details', [app.get_id(), ''],
        error => console.warn(`andromeda: could not open App info: ${error.message}`));
    Main.overview.hide();
}
