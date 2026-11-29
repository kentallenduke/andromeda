import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {liveGreeterDirectory, MAX_IMAGE_BYTES} from './greeterTheme.js';
import {loadWallpaperCover, resolveWallpaper, wallpaperIdentity} from './wallpaper.js';

let writes = Promise.resolve();

function io(object, method, finish, ...args) {
    return new Promise((resolve, reject) => object[method](...args, (source, result) => {
        try {
            resolve(source[finish](result));
        } catch (error) {
            reject(error);
        }
    }));
}

async function read(file, cancellable) {
    try {
        const [, bytes] = await io(file, 'load_contents_async', 'load_contents_finish', cancellable);
        return new TextDecoder().decode(bytes);
    } catch (error) {
        if (error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
            return null;
        throw error;
    }
}

async function atomic(directory, name, cancellable, write) {
    const temporary = directory.get_child(`.${name}-${GLib.uuid_string_random()}`);
    let failure;
    try {
        await write(temporary);
        // copy_async preserves the source's mode, which may be private. GDM
        // needs read access even when the exporting session has a 0077 umask.
        const permissions = new Gio.FileInfo();
        permissions.set_attribute_uint32('unix::mode', 0o644);
        await io(temporary, 'set_attributes_async', 'set_attributes_finish', permissions,
            Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, GLib.PRIORITY_LOW, cancellable);
        await io(temporary, 'move_async', 'move_finish', directory.get_child(name),
            Gio.FileCopyFlags.OVERWRITE, GLib.PRIORITY_LOW, cancellable, null);
    } catch (error) {
        failure = error;
    }
    try {
        await io(temporary, 'delete_async', 'delete_finish', GLib.PRIORITY_LOW, null);
    } catch (error) {
        if (!error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
            failure ??= error;
    }
    if (failure)
        throw failure;
}

function writeText(directory, name, contents, cancellable) {
    return atomic(directory, name, cancellable, temporary =>
        io(temporary, 'replace_contents_bytes_async', 'replace_contents_finish',
            new GLib.Bytes(new TextEncoder().encode(contents)), null, false,
            Gio.FileCreateFlags.REPLACE_DESTINATION, cancellable));
}

export async function exportGreeterBlur(blur) {
    writes = writes.then(async () => {
        for (const path of [`${liveGreeterDirectory()}/palette.json`,
            `${GLib.get_user_cache_dir()}/andromeda/greeter-palette.json`]) {
            try {
                const file = Gio.File.new_for_path(path);
                const contents = await read(file, null);
                if (contents === null)
                    continue;
                const data = JSON.parse(contents);
                if (!data || typeof data !== 'object' || Array.isArray(data))
                    continue;
                data.blur = blur;
                await writeText(file.get_parent(), file.get_basename(), `${JSON.stringify(data, null, 2)}\n`, null);
            } catch {
                // No palette, malformed JSON, or a live directory owned by another
                // user: leave it alone and still try the session's cached palette.
            }
        }
    }).catch(error => console.warn(`andromeda: can't export greeter blur: ${error.message}`));
    await writes;
}

export class LiveGreeterExport {
    constructor(warn = message => console.warn(message)) {
        this.imageWrites = 0;
        this._warn = warn;
        this._cancellable = new Gio.Cancellable();
    }

    queue(palette, file, monitor) {
        this._latest = {palette, file, monitor};
        if (!this._work) {
            // Serialize across feature disable/reenable as well as this instance.
            const pending = writes.then(() => this._drain());
            writes = pending.catch(() => {});
            this._work = pending.finally(() => {
                this._work = null;
                // A caller can queue between the drain's return and this
                // microtask. Include that request in the original wait too.
                if (this._latest && !this._cancellable.is_cancelled()) {
                    const {palette: latest, file: image, monitor: size} = this._latest;
                    return this.queue(latest, image, size);
                }
            });
        }
        return this._work;
    }

    async _drain() {
        while (this._latest && !this._cancellable.is_cancelled()) {
            await new Promise(resolve => {
                this._resolveIdle = resolve;
                this._idle = GLib.idle_add(GLib.PRIORITY_LOW, () => {
                    this._idle = 0;
                    this._resolveIdle = null;
                    resolve();
                    return GLib.SOURCE_REMOVE;
                });
            });
            const request = this._latest;
            this._latest = null;
            if (this._cancellable.is_cancelled())
                break;
            try {
                await this._write(request);
            } catch (error) {
                if (!this._cancellable.is_cancelled() && !this._warned) {
                    this._warned = true;
                    this._warn(`andromeda: can't export the live greeter wallpaper: ${error.message}`);
                }
            }
        }
    }

    async _write({palette, file: original, monitor}) {
        const cancellable = this._cancellable;
        const directory = Gio.File.new_for_path(liveGreeterDirectory());
        try {
            const info = await io(directory, 'query_info_async', 'query_info_finish',
                'access::can-write,standard::type', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
                GLib.PRIORITY_LOW, cancellable);
            if (info.get_file_type() !== Gio.FileType.DIRECTORY || !info.get_attribute_boolean('access::can-write'))
                return;
        } catch {
            // The installing user alone owns this directory. No helper or warning
            // is needed for every other user, or when GDM was never configured.
            return;
        }

        const publishPalette = data => writeText(directory, 'palette.json', `${JSON.stringify(data, null, 2)}\n`, cancellable);
        let state;
        try {
            state = await this._writeArtwork(directory, original, monitor, cancellable);
        } catch (error) {
            if (!cancellable.is_cancelled())
                await publishPalette({...palette, artworkRejected: true});
            throw error;
        }
        // No URI or user path in the public palette. Commit the state last so a
        // canceled/failed update always retries the image pair on the next export.
        await publishPalette(palette);
        if (state)
            await writeText(directory, 'state', state, cancellable);
    }

    async _writeArtwork(directory, original, monitor, cancellable) {
        const file = await resolveWallpaper(original, cancellable);
        if (!file)
            throw new Error('The greeter wallpaper image is unavailable');
        const identity = await wallpaperIdentity(file, cancellable);
        if (identity.at(-1) > MAX_IMAGE_BYTES)
            throw new Error('The greeter wallpaper file is too large');
        const state = GLib.compute_checksum_for_string(GLib.ChecksumType.SHA256,
            JSON.stringify([original.get_uri(), identity, monitor.width, monitor.height]), -1);
        const previous = await read(directory.get_child('state'), cancellable);
        const complete = async name => {
            try {
                const info = await io(directory.get_child(name), 'query_info_async', 'query_info_finish',
                    'standard::type', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, GLib.PRIORITY_LOW, cancellable);
                return info.get_file_type() === Gio.FileType.REGULAR;
            } catch {
                return false;
            }
        };
        if (previous === state && await complete('wallpaper') && await complete('cover.jpg'))
            return null;

        const pixbuf = await loadWallpaperCover(file, monitor.width, monitor.height, cancellable);
        // Invalidate the old identity before replacing either image. If the copy
        // only completes in part, reverting to the old wallpaper must rewrite both.
        await writeText(directory, 'state', 'pending', cancellable);
        await atomic(directory, 'wallpaper', cancellable, temporary =>
            io(file, 'copy_async', 'copy_finish', temporary, Gio.FileCopyFlags.OVERWRITE,
                GLib.PRIORITY_LOW, cancellable, null));
        await atomic(directory, 'cover.jpg', cancellable, async temporary => {
            const stream = await io(temporary, 'replace_async', 'replace_finish',
                null, false, Gio.FileCreateFlags.REPLACE_DESTINATION, GLib.PRIORITY_LOW, cancellable);
            try {
                await new Promise((resolve, reject) => pixbuf.save_to_streamv_async(
                    stream, 'jpeg', ['quality'], ['92'], cancellable, (_source, result) => {
                        try {
                            resolve(GdkPixbuf.Pixbuf.save_to_stream_finish(result));
                        } catch (error) {
                            reject(error);
                        }
                    }));
            } finally {
                await io(stream, 'close_async', 'close_finish', GLib.PRIORITY_LOW, null);
            }
        });
        this.imageWrites++;
        return state;
    }

    disable() {
        this._latest = null;
        this._cancellable.cancel();
        if (this._idle)
            GLib.source_remove(this._idle);
        this._idle = 0;
        this._resolveIdle?.();
        this._resolveIdle = null;
    }
}
