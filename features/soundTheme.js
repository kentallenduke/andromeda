import Meta from 'gi://Meta';

import {ShellSounds} from '../lib/shellSounds.js';
import {soundThemeWrapper} from '../lib/soundThemeWrapper.js';
import {disposeSoundTheme} from '../lib/soundTheme.js';

// Keep the custom-theme guard and Shell file redirects across locks.
// SoundPlayer honors event-sounds.
export class SoundThemeFeature {
    enable() {
        soundThemeWrapper.set(this, {});
        this._sounds = new ShellSounds();
        this._sounds.install(Meta.SoundPlayer.prototype, global.datadir);
    }

    disable() {
        this._sounds?.uninstall();
        this._sounds = null;
        soundThemeWrapper.delete(this);
        disposeSoundTheme();
    }
}
