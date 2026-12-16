// gnome-settings-daemon asks for this bare icon when a media key finds no player. It doesn't say which key.
const NO_PLAYER_ICON = 'action-unavailable-symbolic';
const FALLBACK_ICON = 'audio-x-generic-symbolic';

// X keycodes (evdev + 8) of the media keys, from xkeyboard-config's inet symbols.
const KEY_ICONS = new Map([
    [171, 'media-skip-forward-symbolic'],
    [172, 'media-playback-start-symbolic'],
    [173, 'media-skip-backward-symbolic'],
    [174, 'media-playback-stop-symbolic'],
    [176, 'media-seek-backward-symbolic'],
    [208, 'media-playback-start-symbolic'],
    [209, 'media-playback-pause-symbolic'],
    [215, 'media-playback-start-symbolic'],
    [216, 'media-seek-forward-symbolic'],
]);

// The icon of the media key that triggered a grabbed accelerator, or null for any other shortcut.
// GNOME grabs play, next and previous with Ctrl as separate actions.
// actionFor(keycode, control) returns the keybinding action that press triggers, 0 for none.
export function mediaKeyIcon(action, actionFor) {
    if (!action)
        return null;
    for (const [keycode, icon] of KEY_ICONS) {
        if (actionFor(keycode, false) === action || actionFor(keycode, true) === action)
            return icon;
    }
    return null;
}

// What to show instead of the "unavailable" icon, or null when the request is something else.
export function nothingPlaying(iconNames, label, level, keyIcon) {
    if (label || level != null || iconNames[0] !== NO_PLAYER_ICON)
        return null;
    return {iconName: keyIcon ?? FALLBACK_ICON, label: 'Nothing playing'};
}
