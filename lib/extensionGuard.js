import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {SETTINGS_INDEX} from './settingsIndex.js';

export const DEVELOPER_MODE = 'extension-guard-developer-mode';
export const ALLOWED_EXTENSIONS = 'extension-guard-allowed';
export const DISABLED_EXTENSIONS = 'extension-guard-disabled';
export const WARNINGS_SHOWN = 'extension-warnings-shown';
export const FROSTED_GLASS_HINT = 'frosted-glass-hint';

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
    'logomenu@aryan_k': {name: 'Logo Menu', has: 'a launcher'},
    'appindicatorsupport@rgcjonas.gmail.com': {name: 'AppIndicator and KStatusNotifierItem Support',
        has: 'a system tray', keys: ['system-tray-enabled']},
    'ubuntu-appindicators@ubuntu.com': {name: 'Ubuntu AppIndicators', has: 'a system tray', keys: ['system-tray-enabled']},
    'caffeine@patapon.info': {name: 'Caffeine', has: 'Keep display on in Quick Settings'},
    'gsconnect@andyholmes.github.io': {name: 'GSConnect', has: 'Phone Link', keys: ['phone-enabled']},
    'gsconnect@andrew.zaech.com': {name: 'GSConnect', has: 'Phone Link', keys: ['phone-enabled']},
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
    'blur-my-shell@aunetx': {name: 'Blur my Shell', has: 'its own look for the top bar, overview and lock screen',
        hint: {key: 'frosted-glass-enabled',
            text: 'For blurred menus, panels and a blurred taskbar, turn on Frosted glass in Andromeda settings.'}},
    'bluetooth-quick-connect@bjarosze.gmail.com': {name: 'Bluetooth Quick Connect', has: 'Bluetooth in Quick Settings'},
    'impatience@gfxmonk.net': {name: 'Impatience', has: 'an animation speed setting'},
    'compiz-alike-magic-lamp-effect@hermes83.github.com': {name: 'Compiz alike magic lamp effect',
        has: 'its own minimize animation'},
    'vertical-workspaces@G-dH.github.com': {name: 'V-Shell', has: 'its own overview'},
    'lockscreen-extension@pratap.fastmail.fm': {name: 'Lockscreen Extension', has: 'its own lock screen'},
    'CustomizeClockOnLockScreen@pratap.fastmail.fm': {name: 'Customize Clock on Lock Screen', has: 'its own lock screen'},
    'wack-lockscreen-clock@rinzler69-wastaken.github.com': {name: 'WACK - Sonoma Lockscreen', has: 'its own lock screen'},
    'live-lockscreen@nick-redwill': {name: 'Live Lock Screen', has: 'animated lock screen backgrounds with its screen savers'},
    'lock-guard@fthx': {name: 'Lock Guard', has: 'its own lock screen'},
    'hidetopbar@mathieu.bidon.ca': {name: 'Hide Top Bar', has: 'its own top bar'},
    'in-picture@filiprund.cz': {name: 'In Picture', has: 'Picture-in-Picture', keys: ['picture-in-picture-enabled']},
    'rounded-window-corners@fxgn': {name: 'Rounded Window Corners Reborn', has: 'round window corners', keys: ['round-window-corners']},
    'rounded-window-corners@ztrahmet.github.io': {name: 'Rounded Window Corners Native', has: 'round window corners', keys: ['round-window-corners']},
    'rounded-window-corners@yilozt': {name: 'Rounded Window Corners', has: 'round window corners', keys: ['round-window-corners']},
    'rounded-windows@marcosgt.github.io': {name: 'Rounded Window Corners Gnome 50', has: 'round window corners', keys: ['round-window-corners']},
    'weatheroclock@CleoMenezesJr.github.io': {name: "Weather O'Clock", has: 'its own clock'},
};

export const UNTESTED_EXTENSIONS = {
    'just-perfection-desktop@just-perfection': 'Just Perfection',
    'Vitals@CoreCoding.com': 'Vitals',
    'drive-menu@gnome-shell-extensions.gcampax.github.com': 'Removable Drive Menu',
    // Also blocked while Round window corners is on.
    'rounded-window-corners@fxgn': 'Rounded Window Corners Reborn',
    'rounded-window-corners@ztrahmet.github.io': 'Rounded Window Corners Native',
    'rounded-window-corners@yilozt': 'Rounded Window Corners',
    'rounded-windows@marcosgt.github.io': 'Rounded Window Corners Gnome 50',
};

export const NOTICE_EXTENSIONS = {
    'hotedge@jonathan.jdoda.ca': {name: 'Hot Edge', title: 'Hot Edge may get in the way',
        body: "It opens the overview when the pointer presses on the bottom edge of the screen, where Andromeda's taskbar is. Turn it off if the overview opens by accident."},
};

export const COMPATIBLE_EXTENSIONS = [
    'wallshader@wallshader.github.io',
];

export const UBUNTU_SESSION_EXTENSIONS = [
    'ubuntu-dock@ubuntu.com', 'ubuntu-appindicators@ubuntu.com', 'ding@rastersoft.com', 'tiling-assistant@ubuntu.com',
];

export const TILING_ASSISTANT_UUIDS = ['tiling-assistant@ubuntu.com', 'tiling-assistant@leleat-on-github'];

const TILING_ASSISTANT_SCHEMA = 'org.gnome.shell.extensions.tiling-assistant';
const OVERRIDDEN_SETTINGS = 'overridden-settings';
const EMPTY_BINDINGS = new GLib.Variant('as', []);
const TILING_OVERRIDES = [
    ['org.gnome.mutter', ['edge-tiling'], new GLib.Variant('b', false)],
    ['org.gnome.mutter.keybindings', ['toggle-tiled-left', 'toggle-tiled-right'], EMPTY_BINDINGS],
    ['org.gnome.desktop.wm.keybindings', ['maximize', 'unmaximize'], EMPTY_BINDINGS],
];

// The assistant's own setting for each shortcut it blanks.
const TILING_OWN_KEYS = {
    'toggle-tiled-left': 'tile-left-half', 'toggle-tiled-right': 'tile-right-half',
    maximize: 'tile-maximize', unmaximize: 'restore-window',
};

// turnedOff: the guard has just turned it off. The assistant doesn't journal a shortcut it blanks while an earlier
// session's journal is still there, so then an empty shortcut that it binds itself counts as its override too.
export function restoreTilingAssistantOverrides(uuid, dir, turnedOff = false, system = Gio.SettingsSchemaSource.get_default()) {
    if (!TILING_ASSISTANT_UUIDS.includes(uuid))
        return;

    const directory = dir.get_child('schemas');
    let source = system;
    try {
        if (directory.get_child('gschemas.compiled').query_exists(null))
            source = Gio.SettingsSchemaSource.new_from_directory(directory.get_path(), system, false);
    } catch {
        // A broken cache can coexist with Ubuntu's system schema.
    }
    const schema = source?.lookup(TILING_ASSISTANT_SCHEMA, true);
    if (!schema?.get_path() || !schema.has_key(OVERRIDDEN_SETTINGS))
        return;
    const assistant = new Gio.Settings({settings_schema: schema});
    const overrides = assistant.get_user_value(OVERRIDDEN_SETTINGS);
    if (overrides ? overrides.get_type_string() !== 'a{sv}' : !turnedOff)
        return;

    let locked = false;
    for (const [id, keys, override] of TILING_OVERRIDES) {
        const targetSchema = system?.lookup(id, true);
        if (!targetSchema?.get_path())
            continue;
        const settings = new Gio.Settings({settings_schema: targetSchema});
        for (const key of keys) {
            const saved = overrides?.lookup_value(`${id}.${key}`, null);
            const ownKey = TILING_OWN_KEYS[key];
            const unsaved = !saved && turnedOff && ownKey && schema.has_key(ownKey) && assistant.get_strv(ownKey).length > 0;
            if (!saved && !unsaved || !targetSchema.has_key(key) || !settings.get_user_value(key)?.equal(override))
                continue;
            // A locked key keeps the journal, so a later login can still restore it.
            if (!settings.is_writable(key))
                locked = true;
            else if (unsaved || saved.get_type_string() === 'mb' && saved.n_children() === 0)
                settings.reset(key);
            else if (saved.get_type_string() === override.get_type_string() && targetSchema.get_key(key).range_check(saved))
                settings.set_value(key, saved);
        }
    }
    if (!locked)
        assistant.reset(OVERRIDDEN_SETTINGS);
}

export function readGuardDisabled(settings, {includeNotices = false} = {}) {
    const records = new Map();
    for (const value of settings.get_strv(DISABLED_EXTENSIONS)) {
        const [uuid, kind, extra] = value.split('|');
        if (extra === undefined && [undefined, 'listed', 'listed-only'].includes(kind) &&
            (Object.hasOwn(BLOCKED_EXTENSIONS, uuid) || includeNotices && Object.hasOwn(NOTICE_EXTENSIONS, uuid)))
            records.set(uuid, kind ?? '');
    }
    return records;
}

export function writeGuardDisabled(settings, records) {
    return settings.set_strv(DISABLED_EXTENSIONS, [...records].map(([uuid, kind]) => kind ? `${uuid}|${kind}` : uuid));
}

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
