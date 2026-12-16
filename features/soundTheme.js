import Gio from 'gi://Gio';
import Meta from 'gi://Meta';

import {ShellSounds} from '../lib/shellSounds.js';
import {soundThemeWrapper} from '../lib/soundThemeWrapper.js';
import {disposeSoundTheme} from '../lib/soundTheme.js';

// Keep the custom-theme guard and Shell file redirects across locks.
// SoundPlayer honors event-sounds.
export class SoundThemeFeature {
    constructor(extension, settings) {
        this._settings = settings;
    }

    enable() {
        this._settings.connectObject('changed::volume-sound-enabled', () => this._sync(), this);
        this._sync();
        this._sounds = new ShellSounds();
        this._sounds.install(Meta.SoundPlayer.prototype, global.datadir);
    }

    _sync() {
        const enabled = this._settings.get_boolean('volume-sound-enabled');
        soundThemeWrapper.set(this, enabled ? {} : {'audio-volume-change.disabled': {link: '/dev/null'}});
        if (!enabled) {
            // Media keys can replay the sound server's cached sample by name.
            try {
                Gio.Subprocess.new(['pactl', 'remove-sample', 'audio-volume-change'],
                    Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_SILENCE);
            } catch {
                // pactl is optional.
            }
        }
    }

    disable() {
        this._settings.disconnectObject(this);
        this._sounds?.uninstall();
        this._sounds = null;
        soundThemeWrapper.delete(this);
        disposeSoundTheme();
    }
}
