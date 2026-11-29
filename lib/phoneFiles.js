import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const hostQuestion = 'Identity Verification Failed\n' +
    'Verifying the identity of “%s” failed, this happens when ' +
    'you log in to a computer the first time.\n\n' +
    'The identity sent by the remote computer is “%s”. ' +
    'If you want to be absolutely sure it is safe to continue, ' +
    'contact the system administrator.';
const escapeRegex = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// GVfs/OpenSSH supplies [host]:port, sometimes followed by the resolved endpoint
// in parentheses, or just the host when it can't parse OpenSSH's prompt (identity
// “???”). The host is the one the daemon checked against the phone's authenticated
// connection. Match the entire translated unknown-key prompt, never a substring
// (and never the different, changed-key warning).
export function acceptsHostQuestion(message, choices, uri) {
    const endpoint = `[${uri.get_host()}]:${uri.get_port()}`;
    const translate = text => GLib.dgettext('gvfs', text);
    if (choices.length !== 2 || choices[0] !== translate('Log In Anyway') || choices[1] !== translate('Cancel Login'))
        return false;
    const parts = translate(hostQuestion).split('%s');
    if (parts.length !== 3)
        return false;
    const match = message.match(new RegExp(`^${escapeRegex(parts[0])}(.+)${escapeRegex(parts[1])}[^“”\\r\\n]+${escapeRegex(parts[2])}$`));
    return Boolean(match && [uri.get_host(), endpoint, `${endpoint} (${endpoint})`].includes(match[1]));
}

export function unmountPhoneFiles(mount) {
    if (!mount)
        return Promise.resolve();
    return new Promise(resolve => {
        try {
            mount.unmount_with_operation(Gio.MountUnmountFlags.NONE, new Gio.MountOperation(), null, (source, result) => {
                // Busy mounts stay in Files; do not force-close the user's open files.
                try { source.unmount_with_operation_finish(result); } catch { /* best effort */ }
                resolve();
            });
        } catch {
            resolve();
        }
    });
}

export async function mountPhoneFiles(uriString, password, cancellable, active, operations = {}) {
    const uri = GLib.Uri.parse(uriString, GLib.UriFlags.NONE);
    const file = (operations.file ?? Gio.File.new_for_uri)(uriString);
    const op = (operations.mountOperation ?? (() => new Gio.MountOperation()))();
    let asking = true;
    const abort = () => op.reply(Gio.MountOperationResult.ABORTED);
    const signals = [op.connect('ask-password', (_op, _message, user, domain, flags) => {
        if (!asking || !active() || cancellable.is_cancelled() ||
            (user && user !== uri.get_userinfo()) || domain ||
            (flags & Gio.AskPasswordFlags.ANONYMOUS_SUPPORTED)) {
            abort();
            return;
        }
        op.set_username(uri.get_userinfo());
        op.set_password(password);
        op.set_password_save(Gio.PasswordSave.NEVER);
        op.reply(Gio.MountOperationResult.HANDLED);
    }), op.connect('ask-question', (_op, message, choices) => {
        if (!asking || !active() || cancellable.is_cancelled() || !acceptsHostQuestion(message, choices, uri)) {
            abort();
            return;
        }
        op.set_choice(0);
        op.reply(Gio.MountOperationResult.HANDLED);
    })];
    try {
        await new Promise((resolve, reject) => file.mount_enclosing_volume(Gio.MountMountFlags.NONE, op, cancellable, (source, result) => {
            try { source.mount_enclosing_volume_finish(result); resolve(); } catch (error) {
                if (error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.ALREADY_MOUNTED))
                    resolve();
                else
                    reject(error);
            }
        }));
        asking = false;
        // Even a success racing cancellation must be discovered and cleaned up.
        const mount = await new Promise((resolve, reject) => file.find_enclosing_mount_async(
            GLib.PRIORITY_DEFAULT, null, (source, result) => {
                try { resolve(source.find_enclosing_mount_finish(result)); } catch (error) { reject(error); }
            }));
        if (!active() || cancellable.is_cancelled()) {
            await unmountPhoneFiles(mount);
            return null;
        }
        return mount;
    } finally {
        asking = false;
        password = null;
        op.set_password(null);
        for (const signal of signals)
            op.disconnect(signal);
    }
}
