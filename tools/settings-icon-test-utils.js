import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

export const settingsIconFixture = Gio.File.new_for_path(GLib.dir_make_tmp('andromeda-settings-icon-XXXXXX'));
GLib.setenv('XDG_DATA_HOME', settingsIconFixture.get_path(), true);
if (GLib.get_user_data_dir() !== settingsIconFixture.get_path())
    throw new Error('Settings icon tests require an isolated XDG_DATA_HOME');

export function cleanSettingsIconFixture() {
    // GIO may add its own files here (gvfs-metadata), so remove the whole fixture.
    Gio.Subprocess.new(['rm', '-rf', '--', settingsIconFixture.get_path()], Gio.SubprocessFlags.NONE).wait_check(null);
}
