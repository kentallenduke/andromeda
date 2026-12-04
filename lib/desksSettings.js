import Gio from 'gi://Gio';

export const DESK_NAME_MAX_LENGTH = 28;

export function limitDeskName(name) {
    return [...name].slice(0, DESK_NAME_MAX_LENGTH).join('');
}

export function defaultDeskName(index) {
    return `Desktop ${index + 1}`;
}

export function isDefaultDeskName(name) {
    return name === '' || /^Desk(top)? [0-9]+$/.test(name);
}

export function deskName(settings, index) {
    const name = settings.get_strv('workspace-names')[index] ?? '';
    return isDefaultDeskName(name) ? defaultDeskName(index) : name;
}

export function deskSwitcherPlacement(settings) {
    const placement = settings.get_user_value('desk-switcher-placement');
    if (placement !== null)
        return placement.deep_unpack();
    return settings.get_user_value('desk-label-enabled')?.get_boolean() === false ? 'gnome' : 'taskbar';
}

export function effectiveDeskSwitcherPlacement(settings) {
    const placement = deskSwitcherPlacement(settings);
    return placement === 'taskbar' && !settings.get_boolean('taskbar-enabled') ? 'top-bar' : placement;
}

export function restoreDesksSettings(settings) {
    const saved = settings.get_string('desks-saved-dynamic');
    if (saved === '')
        return;
    const mutter = new Gio.Settings({schema_id: 'org.gnome.mutter'});
    const wm = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.preferences'});
    if (!mutter.set_boolean('dynamic-workspaces', saved === 'true') ||
        !wm.set_int('num-workspaces', settings.get_int('desks-saved-count')))
        throw new Error('Cannot restore workspace settings');
    settings.set_string('desks-saved-dynamic', '');
    settings.set_int('desks-saved-count', 0);
}
