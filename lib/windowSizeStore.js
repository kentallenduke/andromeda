import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';

import {ensureDirectory, io} from './desktopStore.js';
import {readWindowSizes, rememberWindowSize} from './launchPlacement.js';

// The next taskbar instance must load after the previous one's last save.
let sizeIO = Promise.resolve();

export class WindowSizeStore {
    constructor(tracker) {
        this._tracker = tracker;
        this._sizes = new Map();
        this._windows = new Set();
        this._timer = 0;
        this._writeQueued = false;
    }

    enable() {
        this._file = Gio.File.new_for_path(`${GLib.get_user_state_dir()}/andromeda/window-sizes.json`);
        sizeIO = sizeIO.then(async () => {
            try {
                const [, bytes] = await io(this._file, 'load_contents_async', 'load_contents_finish', null);
                const sizes = readWindowSizes(new TextDecoder().decode(bytes));
                // A window closed during the read wins over the saved entry.
                for (const [id, size] of this._sizes)
                    rememberWindowSize(sizes, id, size);
                this._sizes = sizes;
            } catch (error) {
                if (!error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
                    console.warn(`Andromeda window sizes: ${error.message}`);
            }
        });
        return sizeIO;
    }

    get(id) {
        return this._sizes.get(id);
    }

    watch(window) {
        this._windows.add(window);
        // WindowTracker drops the association on unmanaged.
        window.connectObject('unmanaging', () => {
            window.disconnectObject(this);
            this._windows.delete(window);
            if (window.get_window_type() !== Meta.WindowType.NORMAL)
                return;
            const id = this._tracker.get_window_app(window)?.get_id();
            const {width, height} = window.get_frame_rect();
            if (!rememberWindowSize(this._sizes, id, {width, height, maximized: window.is_maximized()}))
                return;
            if (this._timer)
                GLib.source_remove(this._timer);
            this._timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1000, () => {
                this._timer = 0;
                this._write();
                return GLib.SOURCE_REMOVE;
            });
        }, this);
    }

    _write() {
        if (this._writeQueued)
            return;
        this._writeQueued = true;
        sizeIO = sizeIO.then(async () => {
            this._writeQueued = false;
            try {
                const text = JSON.stringify(Object.fromEntries(this._sizes));
                await ensureDirectory(this._file.get_parent());
                await io(this._file, 'replace_contents_bytes_async', 'replace_contents_finish',
                    new GLib.Bytes(new TextEncoder().encode(text)), null, false,
                    Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION, null);
            } catch (error) {
                console.warn(`Andromeda window sizes: ${error.message}`);
            }
        });
    }

    disable() {
        if (this._timer) {
            GLib.source_remove(this._timer);
            this._timer = 0;
            this._write();
        }
        for (const window of this._windows)
            window.disconnectObject(this);
        this._windows.clear();
    }
}
