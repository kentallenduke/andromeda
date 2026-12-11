import Gio from 'gi://Gio';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {notificationSoundsAllowed} from './alertSounds.js';
import {isUserSession} from './sessionMode.js';
import {DISABLED, themeSound, themeSoundPath} from './soundTheme.js';

export function playQuickShareSound(settings, event, fallback,
    {feedback = false, allowLocked = false, soundSettings = null, notificationSettings = null} = {}) {
    const {sessionMode} = Main;
    if (!(isUserSession(sessionMode) && !sessionMode.isLocked || allowLocked && sessionMode.currentMode === 'unlock-dialog'))
        return false;
    soundSettings ??= new Gio.Settings({schema_id: 'org.gnome.desktop.sound'});
    notificationSettings ??= new Gio.Settings({schema_id: 'org.gnome.desktop.notifications'});
    if (!notificationSoundsAllowed(settings.get_boolean('notification-sounds-enabled'),
        soundSettings.get_boolean('event-sounds'), feedback || notificationSettings.get_boolean('show-banners'),
        !feedback && Main.layoutManager.primaryMonitor?.inFullscreen))
        return false;
    try {
        const name = themeSound(event, fallback);
        if (!name || themeSoundPath(name) === DISABLED)
            return false;
        global.display.get_sound_player().play_from_theme(name, 'Swoop Share', null);
        return true;
    } catch (error) {
        console.warn(`andromeda: unable to play Quick Share sound: ${error.message}`);
        return false;
    }
}
