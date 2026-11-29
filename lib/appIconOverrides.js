import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {ABOUT_COMPUTER_DESKTOP_ID} from './settingsDesktopEntry.js';

const icons = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().get_child('icons');
const customIcons = Gio.File.new_for_path(`${GLib.get_user_data_dir()}/andromeda/app-icons`);
export const APP_CUSTOM_MARKER = 'X-Andromeda-Custom';
const overrides = new Map([
    ['org.gnome.Andromeda.Settings.desktop', {
        color: new Gio.FileIcon({file: icons.get_child('andromeda-app-settings.svg')}),
        symbolic: new Gio.FileIcon({file: icons.get_child('andromeda-settings-symbolic.svg')}),
    }],
    [ABOUT_COMPUTER_DESKTOP_ID, {
        color: new Gio.FileIcon({file: icons.get_child('andromeda-app-about.svg')}),
        symbolic: new Gio.FileIcon({file: icons.get_child('andromeda-about-symbolic.svg')}),
    }],
]);

export function appIsCustomized(app) {
    const info = app?.get_app_info?.() ?? app;
    return [APP_CUSTOM_MARKER, 'X-Andromeda-Custom-Name', 'X-Andromeda-Custom-Icon']
        .some(key => info?.get_boolean?.(key));
}

// Accept Shell.App and Gio.AppInfo. Override-only lookup also lets callers retain
// native app textures and the normal symbolic lookup for all other applications.
export function appIcon(app, {symbolic = false, fallback = true} = {}) {
    const info = app?.get_app_info?.() ?? app;
    const icon = info?.get_icon?.() ?? null;
    if (icon instanceof Gio.FileIcon && icon.get_file().has_prefix(customIcons))
        return icon;
    const override = overrides.get(app?.get_id?.() ?? info?.get_id?.());
    return override?.[symbolic ? 'symbolic' : 'color'] ?? (fallback ? icon : null);
}
