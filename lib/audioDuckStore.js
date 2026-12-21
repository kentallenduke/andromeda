import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {AudioDuck, readOwedVolumes} from './audioDuck.js';
import {headphoneKind} from './audioIcons.js';
import {ensureDirectory, io} from './desktopStore.js';

// The next instance must load after the previous one's last save.
let volumeIO = Promise.resolve();
let written = '{}';

const store = {
    get file() {
        return Gio.File.new_for_path(`${GLib.get_user_state_dir()}/andromeda/dictation-duck.json`);
    },

    load() {
        const result = volumeIO.then(async () => {
            try {
                const [, bytes] = await io(this.file, 'load_contents_async', 'load_contents_finish', null);
                written = new TextDecoder().decode(bytes);
                return readOwedVolumes(written);
            } catch (error) {
                if (!(error instanceof GLib.Error) || !error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
                    console.warn(`Andromeda Dictation volumes: ${error.message}`);
                return new Map();
            }
        });
        volumeIO = result;
        return result;
    },

    save(owed) {
        const text = JSON.stringify(Object.fromEntries(owed));
        volumeIO = volumeIO.then(async () => {
            if (text === written)
                return;
            try {
                await ensureDirectory(this.file.get_parent());
                await io(this.file, 'replace_contents_bytes_async', 'replace_contents_finish',
                    new GLib.Bytes(new TextEncoder().encode(text)), null, false,
                    Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION, null);
                written = text;
            } catch (error) {
                console.warn(`Andromeda Dictation volumes: ${error.message}`);
            }
        });
    },
};

export function openAudioDuck(control, after) {
    const duck = new AudioDuck({control, after, store, isHeadphones: sink => headphoneKind(control, sink) !== null});
    duck.enable();
    return duck;
}
