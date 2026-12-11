import {SETTINGS_INDEX} from './settingsIndex.js';

export const DEVELOPER_MODE = 'extension-guard-developer-mode';
export const ALLOWED_EXTENSIONS = 'extension-guard-allowed';
export const WARNINGS_SHOWN = 'extension-warnings-shown';

const POLKIT_PREFIX = 'io.github.kentallenduke.Andromeda';
export const DEVELOPER_MODE_ACTION = `${POLKIT_PREFIX}.developer-mode`;
export const UNSUPPORTED_EXTENSION_ACTION = `${POLKIT_PREFIX}.unsupported-extension`;

export const BLOCKED_EXTENSIONS = {
    'dash-to-dock@micxgx.gmail.com': {name: 'Dash to Dock', has: 'a taskbar'},
    'ubuntu-dock@ubuntu.com': {name: 'Ubuntu Dock', has: 'a taskbar'},
    'dash-to-panel@jderose9.github.com': {name: 'Dash to Panel', has: 'a taskbar'},
    'dash2dock-lite@icedman.github.com': {name: 'Dash2Dock Animated', has: 'a taskbar'},
    'window-list@gnome-shell-extensions.gcampax.github.com': {name: 'Window List', has: 'a taskbar'},
    'apps-menu@gnome-shell-extensions.gcampax.github.com': {name: 'Apps Menu', has: 'a launcher'},
    'arcmenu@arcmenu.com': {name: 'ArcMenu', has: 'a launcher'},
    'appindicatorsupport@rgcjonas.gmail.com': {name: 'AppIndicator and KStatusNotifierItem Support',
        has: 'a system tray', keys: ['system-tray-enabled']},
    'ubuntu-appindicators@ubuntu.com': {name: 'Ubuntu AppIndicators', has: 'a system tray', keys: ['system-tray-enabled']},
    'caffeine@patapon.info': {name: 'Caffeine', has: 'Keep display on in Quick Settings'},
    'gsconnect@andyholmes.github.io': {name: 'GSConnect', has: 'Phone Link', keys: ['phone-enabled']},
    'clipboard-indicator@tudmotu.com': {name: 'Clipboard Indicator', has: 'clipboard history',
        keys: ['clipboard-enabled']},
    'clipboard-history@alexsaveau.dev': {name: 'Clipboard History', has: 'clipboard history', keys: ['clipboard-enabled']},
    'pano@elhan.io': {name: 'Pano', has: 'clipboard history', keys: ['clipboard-enabled']},
    'ding@rastersoft.com': {name: 'Desktop Icons NG', has: 'desktop icons', keys: ['desktop-icons-enabled']},
    'gtk4-ding@smedius.gitlab.com': {name: 'Gtk4 Desktop Icons NG', has: 'desktop icons', keys: ['desktop-icons-enabled']},
    'add-to-desktop@tommimon.github.com': {name: 'Add to Desktop', has: 'desktop icons', keys: ['desktop-icons-enabled']},
    'workspace-indicator@gnome-shell-extensions.gcampax.github.com': {name: 'Workspace Indicator', has: 'desks'},
    'space-bar@luchrioh': {name: 'Space Bar', has: 'desks'},
    'tiling-assistant@leleat-on-github': {name: 'Tiling Assistant', has: 'window layouts'},
    'tiling-assistant@ubuntu.com': {name: 'Ubuntu Tiling Assistant', has: 'window layouts'},
    'tilingshell@ferrarodomenico.com': {name: 'Tiling Shell', has: 'window layouts'},
    'gTile@vibou': {name: 'gTile', has: 'window layouts'},
    'wintile@nowsci.com': {name: 'WinTile', has: 'window layouts'},
    'nightthemeswitcher@romainvigier.fr': {name: 'Night Theme Switcher', has: 'a dark theme schedule'},
    'mediacontrols@cliffniff.github.com': {name: 'Media Controls', has: 'media controls', keys: ['media-chip-enabled']},
    'mediashell@wstxda.github.com': {name: 'Media Shell', has: 'media controls', keys: ['media-chip-enabled']},
    'gnome-shell-screenshot@ttll.de': {name: 'Screenshot Tool', has: 'screen capture'},
    'EasyScreenCast@iacopodeenosee.gmail.com': {name: 'EasyScreenCast', has: 'screen capture'},
    'wiggle@mechtifs': {name: 'Wiggle', has: 'cursor wiggle features',
        keys: ['magic-pointer-enabled', 'magic-pointer-wiggle'], anyKeys: ['cursor-shake-enabled']},
    'text-scaler@gnome-shell-extensions.mariospr.org': {name: 'Text Scaler', has: 'Large Text'},
    'user-theme@gnome-shell-extensions.gcampax.github.com': {name: 'User Themes', has: 'its own shell theme'},
    'bluetooth-quick-connect@bjarosze.gmail.com': {name: 'Bluetooth Quick Connect', has: 'Bluetooth in Quick Settings'},
    'impatience@gfxmonk.net': {name: 'Impatience', has: 'an animation speed setting'},
    'vertical-workspaces@G-dH.github.com': {name: 'V-Shell', has: 'its own overview'},
    'lockscreen-extension@pratap.fastmail.fm': {name: 'Lockscreen Extension', has: 'its own lock screen'},
    'CustomizeClockOnLockScreen@pratap.fastmail.fm': {name: 'Customize Clock on Lock Screen', has: 'its own lock screen'},
    'wack-lockscreen-clock@rinzler69-wastaken.github.com': {name: 'WACK - Sonoma Lockscreen', has: 'its own lock screen'},
    'lock-guard@fthx': {name: 'Lock Guard', has: 'its own lock screen'},
    'hidetopbar@mathieu.bidon.ca': {name: 'Hide Top Bar', has: 'its own top bar'},
    'weatheroclock@CleoMenezesJr.github.io': {name: "Weather O'Clock", has: 'its own clock'},
};

export const UNTESTED_EXTENSIONS = {
    'just-perfection-desktop@just-perfection': 'Just Perfection',
    'blur-my-shell@aunetx': 'Blur my Shell',
    'Vitals@CoreCoding.com': 'Vitals',
    'drive-menu@gnome-shell-extensions.gcampax.github.com': 'Removable Drive Menu',
    'rounded-window-corners@fxgn': 'Rounded Window Corners Reborn',
    'rounded-window-corners@ztrahmet.github.io': 'Rounded Window Corners Native',
    'rounded-window-corners@yilozt': 'Rounded Window Corners',
    'rounded-windows@marcosgt.github.io': 'Rounded Window Corners Gnome 50',
};

export const COMPATIBLE_EXTENSIONS = [
    'in-picture@filiprund.cz', 'wallshader@wallshader.github.io', 'live-lockscreen@nick-redwill',
];

export const FEATURE_KEYS = [...new Set(Object.values(BLOCKED_EXTENSIONS)
    .flatMap(({keys = [], anyKeys = []}) => [...keys, ...anyKeys]))];

const PREFS_FALLBACK = {
    'system-tray-enabled': {page: 'top-bar', title: 'System tray'},
    'clipboard-enabled': {page: 'top-bar', title: 'Clipboard history'},
    'desktop-icons-enabled': {page: 'home-screen', title: 'Desktop icons'},
    'phone-enabled': {page: 'phone', title: 'Phone Link'},
    'media-chip-enabled': {page: 'top-bar', title: 'Media chip'},
    'magic-pointer-wiggle': {page: 'glint', title: 'Wiggle to start'},
    'cursor-shake-enabled': {page: 'glint', title: 'Shake to find cursor'},
};

export function isBlocked(uuid, settings, developerMode = settings.get_boolean(DEVELOPER_MODE)) {
    if (developerMode || !Object.hasOwn(BLOCKED_EXTENSIONS, uuid))
        return false;
    const {keys, anyKeys} = BLOCKED_EXTENSIONS[uuid];
    return (!keys && !anyKeys) || (keys?.every(key => settings.get_boolean(key)) ?? false) ||
        (anyKeys?.some(key => settings.get_boolean(key)) ?? false);
}

export function guardPreferences(entry, settings) {
    const keys = (entry.anyKeys ?? []).filter(key => settings.get_boolean(key));
    if (entry.keys?.length && entry.keys.every(key => settings.get_boolean(key)))
        keys.push(entry.keys.at(-1));
    return [...new Set(keys)]
        .map(key => SETTINGS_INDEX.find(row => row.key === key) ?? PREFS_FALLBACK[key])
        .filter(Boolean);
}
