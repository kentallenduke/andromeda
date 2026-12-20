import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {enumerate, io} from './desktopStore.js';

export function desktopCall(destination, path, iface, method, parameters, cancellable) {
    return io(Gio.DBus.session, 'call', 'call_finish', destination, path, iface, method,
        parameters, null, Gio.DBusCallFlags.NONE, -1, cancellable);
}

export function appLaunchPlatformData(token) {
    if (!token)
        return {};
    const value = new GLib.Variant('s', token);
    return {'activation-token': value, 'desktop-startup-id': value};
}

export async function openLocationInNewWindow(uri, context, cancellable) {
    const appInfo = Gio.AppInfo.get_default_for_type('inode/directory', false);
    if (appInfo?.get_id() !== 'org.gnome.Nautilus.desktop')
        return false;

    cancellable?.set_error_if_cancelled();
    const token = context.get_startup_notify_id(appInfo, [Gio.File.new_for_uri(uri)]);
    try {
        await desktopCall('org.gnome.Nautilus', '/org/gnome/Nautilus', 'org.gtk.Application',
            'Open', new GLib.Variant('(assa{sv})', [[uri], 'new-window', appLaunchPlatformData(token)]), cancellable);
        return true;
    } catch (error) {
        // A request with a lost reply may already have opened a window.
        if ([Gio.DBusError.NO_REPLY, Gio.DBusError.TIMEOUT, Gio.DBusError.TIMED_OUT,
            Gio.DBusError.DISCONNECTED, Gio.DBusError.IO_ERROR].some(code => error.matches?.(Gio.DBusError, code)) ||
            [Gio.IOErrorEnum.CANCELLED, Gio.IOErrorEnum.TIMED_OUT, Gio.IOErrorEnum.CLOSED,
                Gio.IOErrorEnum.CONNECTION_CLOSED].some(code => error.matches?.(Gio.IOErrorEnum, code)))
            throw error;
        if (token)
            context.launch_failed(token);
        return false;
    }
}

export function applicationsForType(contentType) {
    const apps = [...(Gio.AppInfo.get_recommended_for_type(contentType) ?? []), ...(Gio.AppInfo.get_all_for_type(contentType) ?? [])];
    return apps.filter((app, i) => apps.findIndex(other => app.equal(other)) === i);
}

export function archiveFormats() {
    const find = name => GLib.find_program_in_path(name);
    const roller = find('file-roller');
    return [
        ...(roller || find('zip') ? ['.zip'] : []),
        ...(roller || find('tar') && find('xz') ? ['.tar.xz'] : []),
        ...(find('7zz') || find('7z') ? ['.7z'] : []),
    ];
}

// Arguments are passed directly to exec; even leading dashes and shell syntax in names
// are literal. The caller reserves a fresh target before starting the archiver.
export function archiveCommand(format, target, files) {
    const roller = GLib.find_program_in_path('file-roller');
    if (roller)
        return [roller, `--add-to=${target}`, ...files.map(name => `./${name}`)];
    if (format === '.zip')
        return ['zip', '-r', target, '--', ...files.map(name => `./${name}`)];
    if (format === '.tar.xz')
        return ['tar', '-cJf', target, '--', ...files];
    if (format === '.7z')
        return [GLib.find_program_in_path('7zz') ?? '7z', 'a', '-spd', target, '--', ...files.map(name => `./${name}`)];
    throw new Error('Unsupported archive format');
}

export async function deleteTree(file, cancellable) {
    const info = await io(file, 'query_info_async', 'query_info_finish', 'standard::type',
        Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, GLib.PRIORITY_DEFAULT, cancellable);
    if (info.get_file_type() === Gio.FileType.DIRECTORY) {
        for (const child of await enumerate(file, 'standard::name', cancellable))
            await deleteTree(file.get_child(child.get_name()), cancellable);
    }
    await io(file, 'delete_async', 'delete_finish', GLib.PRIORITY_DEFAULT, cancellable);
}

export async function emptyTrash(file, cancellable) {
    try {
        await desktopCall('org.gnome.Nautilus', '/org/gnome/Nautilus/FileOperations2',
            'org.gnome.Nautilus.FileOperations2', 'EmptyTrash', new GLib.Variant('(ba{sv})', [false, {}]), cancellable);
        return;
    } catch (error) {
        // Fall back only when Nautilus does not implement this service. A timed-out
        // or denied request may already be running and must not start a second delete.
        if (![Gio.DBusError.SERVICE_UNKNOWN, Gio.DBusError.NAME_HAS_NO_OWNER,
            Gio.DBusError.UNKNOWN_OBJECT, Gio.DBusError.UNKNOWN_INTERFACE, Gio.DBusError.UNKNOWN_METHOD]
            .some(code => error.matches?.(Gio.DBusError, code)))
            throw error;
    }
    for (const child of await enumerate(file, 'standard::name', cancellable))
        await deleteTree(file.get_child(child.get_name()), cancellable);
}
