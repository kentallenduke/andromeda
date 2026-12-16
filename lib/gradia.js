import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';

const GRADIA = 'be.alexandervanhee.gradia';
export const GRADIA_STORE_URI = `appstream://${GRADIA}`;

// Gradia 1.14.0 ignores files sent over D-Bus (its issue 382), but its command line opens them. Flatpak's
// Exec line keeps forwarding files from outside the sandbox. Other apps launch as they are.
export function launchInfo(app) {
    if (app.get_id() !== `${GRADIA}.desktop`)
        return app;
    const entry = new GLib.KeyFile();
    entry.load_from_file(app.get_filename(), GLib.KeyFileFlags.NONE);
    entry.set_boolean('Desktop Entry', 'DBusActivatable', false);
    return GioUnix.DesktopAppInfo.new_from_keyfile(entry);
}
