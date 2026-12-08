import Shell from 'gi://Shell';
import St from 'gi://St';

import {appIcon} from './appIconOverrides.js';

// Shell 51 evicts changed desktop entries from its ID cache, but a running
// Shell.App can still own the windows. Resolve presentation independently.
export function currentApp(app, system = Shell.AppSystem.get_default()) {
    const id = app?.get_id?.();
    return id ? system.lookup_app(id) ?? app : app;
}

export function watchAppIdentity(actor, app, update, {initial = false} = {}) {
    if (!app?.get_id?.() || app.is_window_backed?.())
        return;
    const system = Shell.AppSystem.get_default();
    const read = () => {
        const current = currentApp(app, system);
        return {app: current, name: current.get_name?.(), icon: appIcon(current)};
    };
    let previous = read();
    if (initial)
        update(previous);
    system.connectObject('installed-changed', () => {
        const next = read();
        const sameIcon = next.icon === previous.icon ||
            (next.icon && previous.icon && next.icon.equal(previous.icon));
        if (next.name !== previous.name || !sameIcon) {
            previous = next;
            update(next);
        }
    }, actor);
}

export function liveAppIcon(app, size, fallback = 'application-x-executable-symbolic') {
    const current = currentApp(app);
    if (current && !current.get_app_info())
        return current.create_icon_texture(size);
    const icon = new St.Icon({gicon: appIcon(current), fallback_icon_name: fallback, icon_size: size});
    watchAppIdentity(icon, app, identity => { icon.gicon = identity.icon; });
    return icon;
}
