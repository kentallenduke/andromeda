import {settingsIconFixture, cleanSettingsIconFixture} from './settings-icon-test-utils.js';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {appIcon} from '../lib/appIconOverrides.js';
import {ABOUT_COMPUTER_DESKTOP_ID, ensureAboutComputerDesktopEntry, ensureSettingsDesktopEntry}
    from '../lib/settingsDesktopEntry.js';
import {ABOUT_ICON_PATH, setAppColorIconSessionCheck, SETTINGS_ICON_PATH} from '../lib/appColorIcons.js';

const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const apps = [
    ['org.gnome.Andromeda.Settings.desktop', SETTINGS_ICON_PATH, ensureSettingsDesktopEntry],
    [ABOUT_COMPUTER_DESKTOP_ID, ABOUT_ICON_PATH, ensureAboutComputerDesktopEntry],
].map(([id, path, ensure]) => {
    const file = settingsIconFixture.resolve_relative_path(path);
    const bundled = root.get_child('icons').get_child(file.get_basename());
    const entry = settingsIconFixture.resolve_relative_path(`applications/${id}`);
    return {app: {get_id: () => id}, file, bundled, entry, ensure};
});
const blocker = settingsIconFixture.get_child('andromeda');
setAppColorIconSessionCheck(() => true);
try {
    GLib.file_set_contents(blocker.get_path(), 'not a directory');
    for (const {app, bundled, entry, ensure} of apps) {
        if (!appIcon(app).get_file().equal(bundled))
            throw new Error(`${app.get_id()} must use its bundled icon when the stable file cannot be created`);
        await ensure(root.get_path(), null);
        const keyfile = new GLib.KeyFile();
        keyfile.load_from_file(entry.get_path(), GLib.KeyFileFlags.NONE);
        if (keyfile.get_string('Desktop Entry', 'Icon') !== bundled.get_path())
            throw new Error(`${app.get_id()} must use the same bundled fallback in its desktop entry`);
    }
    blocker.delete(null);
    for (const {app, file, bundled} of apps) {
        if (!appIcon(app).get_file().equal(bundled) || file.query_exists(null))
            throw new Error(`First-use creation for ${app.get_id()} must be attempted only once per Shell process`);
    }
    print('PASS: Settings and About overrides and desktop entries use the bundled fallbacks after failed writes');
} finally {
    for (const file of [...apps.map(({entry}) => entry), settingsIconFixture.get_child('applications'), blocker]) {
        if (file.query_exists(null))
            file.delete(null);
    }
    cleanSettingsIconFixture();
}
