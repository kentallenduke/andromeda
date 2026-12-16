import GLib from 'gi://GLib';

import {DISABLED, disposeSoundTheme, themeSoundPath} from './soundTheme.js';

const SOUNDS = ['device-added', 'device-removed', 'screen-capture'];

export function shellSoundName(path, datadir) {
    for (const name of SOUNDS) {
        if (path === GLib.build_filenamev([datadir, 'sounds', `${name}.oga`]))
            return name;
    }
    return null;
}

export class ShellSounds {
    install(prototype, datadir, resolve = themeSoundPath) {
        if (this._uninstall)
            return;
        const original = prototype.play_from_file;
        let enabled = true;
        // stock: gi://Meta SoundPlayer
        prototype.play_from_file = function (...args) {
            const [file, description, cancellable] = args;
            let event = enabled ? shellSoundName(file?.get_path(), datadir) : null;
            let path = null;
            if (event === 'screen-capture') {
                // Look in the selected theme and its parents before the implicit
                // fallback, honoring a mute marker as well as a direct sound.
                path = resolve(event, null, {fallback: false});
                if (path === null)
                    event = 'completion-rotation';
            }
            if (event !== null) {
                path ??= resolve(event, null);
                if (path === DISABLED)
                    return;
                if (path !== null)
                    return this.play_from_theme(event, description, cancellable);
            }
            return original.apply(this, args);
        };
        this._uninstall = () => {
            // Retained callbacks must keep falling back, even after a new install.
            enabled = false;
            prototype.play_from_file = original;
            disposeSoundTheme();
        };
    }

    uninstall() {
        this._uninstall?.();
        this._uninstall = null;
    }
}
