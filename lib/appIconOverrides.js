import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {ABOUT_COMPUTER_DESKTOP_ID, TIPS_DESKTOP_ID} from './settingsDesktopEntry.js';
import {appColorIcon, SETTINGS_ICON_NAME, ABOUT_ICON_NAME, TIPS_ICON_NAME} from './appColorIcons.js';

const icons = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().get_child('icons');
const customIcons = Gio.File.new_for_path(`${GLib.get_user_data_dir()}/andromeda/app-icons`);
export const APP_CUSTOM_MARKER = 'X-Andromeda-Custom';
const overrides = new Map([
    ['org.gnome.Andromeda.Settings.desktop', {
        color: SETTINGS_ICON_NAME,
        symbolic: new Gio.FileIcon({file: icons.get_child('andromeda-settings-symbolic.svg')}),
    }],
    [ABOUT_COMPUTER_DESKTOP_ID, {
        color: ABOUT_ICON_NAME,
        symbolic: new Gio.FileIcon({file: icons.get_child('andromeda-about-symbolic.svg')}),
    }],
    [TIPS_DESKTOP_ID, {
        color: TIPS_ICON_NAME,
        symbolic: new Gio.FileIcon({file: icons.get_child('andromeda-tips-symbolic.svg')}),
    }],
]);

export function settingsIcon() {
    return appColorIcon(SETTINGS_ICON_NAME);
}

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
    if (override)
        return symbolic ? override.symbolic : appColorIcon(override.color);
    return fallback ? icon : null;
}
