import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

export const LOCAL_APPLICATION_ID = 'org.gnome.Andromeda.MagicPointer.Local';
export const LOCAL_IMAGE_LIMIT = 4;

export function localModelSettings(extensionPath) {
    const schemas = Gio.SettingsSchemaSource.get_default();
    const directory = extensionPath.get_child('schemas');
    const source = directory.get_child('gschemas.compiled').query_exists(null)
        ? Gio.SettingsSchemaSource.new_from_directory(directory.get_path(), schemas, false) : schemas;
    const schema = source.lookup('org.gnome.shell.extensions.andromeda', true);
    // The standalone benchmark also runs from an uninstalled checkout.
    return schema?.has_key('local-model-server') ? new Gio.Settings({settings_schema: schema})
        : {get_string: () => '', get_boolean: () => false};
}

export function selectionDirectory() {
    return Gio.File.new_for_path(`${GLib.get_user_runtime_dir()}/andromeda`);
}

export function selectionFile(path) {
    const directory = selectionDirectory();
    const name = GLib.path_get_basename(path);
    if (!/^magic-pointer-[\da-f-]{36}\.png$/.test(name) || path !== directory.get_child(name).get_path())
        throw new Error('Invalid Glint selection path');
    return directory.get_child(name);
}

export function removeSelections(paths) {
    for (const path of paths) {
        try {
            selectionFile(path).delete(null);
        } catch (error) {
            if (!error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
                console.warn(`Glint selection: ${error.message}`);
        }
    }
}
