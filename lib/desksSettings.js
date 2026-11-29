import Gio from 'gi://Gio';

export function deskName(settings, index) {
    return settings.get_strv('workspace-names')[index] || `Desk ${index + 1}`;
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
