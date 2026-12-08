import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

export function removeTempTree(file) {
    const flags = Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS;
    if (file.query_file_type(flags, null) === Gio.FileType.DIRECTORY) {
        const children = file.enumerate_children('standard::name', flags, null);
        try {
            for (const info of children)
                removeTempTree(file.get_child(info.get_name()));
        } finally {
            children.close(null);
        }
    }
    // GLib removes local files directly, so GVfs cannot recreate its metadata here.
    const path = file.get_path();
    if (GLib.remove(path) !== 0)
        throw new Error(`Could not remove temporary test path ${path}`);
}
