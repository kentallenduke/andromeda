export const ANDROMEDA = 'org.gnome.shell.extensions.andromeda';
export const MUTTER = 'org.gnome.mutter';
export const WM_KEYS = 'org.gnome.desktop.wm.keybindings';
export const MUTTER_KEYS = 'org.gnome.mutter.keybindings';
const SHELL_KEYS = 'org.gnome.shell.keybindings';
export const MEDIA_KEYS = 'org.gnome.settings-daemon.plugins.media-keys';
export const CUSTOM_SHORTCUT = `${MEDIA_KEYS}.custom-keybinding`;
export const CUSTOM_LIST_KEY = 'custom-keybindings';
export const QUARTER_TILING_KEY = 'window-tiling-quarters';

export const CONFLICT_SCHEMAS = [WM_KEYS, MUTTER_KEYS, 'org.gnome.mutter.wayland.keybindings', SHELL_KEYS, MEDIA_KEYS];

const row = (schema, key, title, subtitle = '', options = {}) =>
    ({schema, key, title, subtitle, editable: true, ...options});

export const SHORTCUT_GROUPS = [
    {title: 'Andromeda', rows: [
        row(MUTTER, 'overlay-key', 'Open the app drawer', 'Press and release',
            {editable: false, name: 'keyboard-shortcuts'}),
        row(ANDROMEDA, 'magic-pointer-shortcut', 'Glint'),
        row(ANDROMEDA, 'quick-insert-shortcut', 'Drop-in'),
        row(ANDROMEDA, 'clipboard-shortcut', 'Clipboard history'),
        row(ANDROMEDA, 'rambler-shortcut', 'Dictation', 'Hold to speak'),
    ]},
    {title: 'Desks', rows: [
        row(ANDROMEDA, 'desks-switch-previous', 'Switch to the previous desk'),
        row(ANDROMEDA, 'desks-switch-next', 'Switch to the next desk'),
        row(ANDROMEDA, 'desks-move-previous', 'Move window to the previous desk'),
        row(ANDROMEDA, 'desks-move-next', 'Move window to the next desk'),
        row(SHELL_KEYS, 'toggle-overview', 'Show all desks'),
    ]},
    {title: 'Windows', rows: [
        row(MUTTER_KEYS, 'toggle-tiled-left', 'Snap left'),
        row(MUTTER_KEYS, 'toggle-tiled-right', 'Snap right'),
        row(WM_KEYS, 'maximize', 'Maximize', 'From a half: its top quarter', {subtitleKey: QUARTER_TILING_KEY}),
        row(WM_KEYS, 'unmaximize', 'Restore', 'From a half: its bottom quarter', {subtitleKey: QUARTER_TILING_KEY}),
        row(WM_KEYS, 'minimize', 'Minimize'),
        row(WM_KEYS, 'close', 'Close window'),
        row(WM_KEYS, 'switch-applications', 'Switch apps'),
    ]},
    {title: 'Taskbar', rows: [
        row(SHELL_KEYS, 'switch-to-application-1', 'Open taskbar app 1 to 9', '', {
            editable: false, rangeKeys: Array.from({length: 9}, (_, index) => `switch-to-application-${index + 1}`),
        }),
    ]},
    {title: 'System', rows: [
        row(SHELL_KEYS, 'toggle-quick-settings', 'Quick Settings'),
        row(SHELL_KEYS, 'toggle-message-tray', 'Calendar and notifications'),
        row(MEDIA_KEYS, 'screensaver', 'Lock screen'),
        row(ANDROMEDA, 'agent-control-stop-shortcut', 'Stop desktop control', 'While a program controls the desktop'),
        row(MEDIA_KEYS, 'logout', 'Sign out'),
        row(SHELL_KEYS, 'show-screenshot-ui', 'Screenshot'),
        row(SHELL_KEYS, 'show-screen-recording-ui', 'Screen recording'),
    ]},
    {title: 'Accessibility', rows: [
        row(MEDIA_KEYS, 'magnifier', 'Zoom'),
        row(MEDIA_KEYS, 'screenreader', 'Screen reader'),
    ]},
];

export function accelerators(value) {
    return (Array.isArray(value) ? value : [value]).filter(item => item && item !== 'disabled');
}

export function keyLimit(type) {
    return type === 'as' ? 4 : 1;
}

export function isValidRecording(keyName, mods, commandModifiers) {
    return !!keyName && (!!(mods & commandModifiers) || /^F([1-9]|1[0-9]|2[0-4])$/.test(keyName) ||
        ['Print', 'Pause', 'Scroll_Lock'].includes(keyName) || keyName.startsWith('XF86'));
}

export function sameShortcut(a, b) {
    return !!a && !!b && a.schema === b.schema && a.key === b.key && a.path === b.path;
}

export function findConflict(accelerator, sources, self, {parse, keyvalToLower, modifierMask}) {
    const normalize = value => {
        const [valid, keyval, mods] = parse(value);
        return valid ? [keyvalToLower(keyval), mods & modifierMask] : [];
    };
    if (!accelerator || accelerator === 'disabled')
        return [];
    const [keyval, mods] = normalize(accelerator);
    if (keyval === undefined)
        return [];
    const conflicts = [];
    for (const source of sources) {
        if (sameShortcut(source, self))
            continue;
        const active = accelerators(source.accelerators);
        const remaining = active.filter(value => {
            const [otherKeyval, otherMods] = normalize(value);
            return otherKeyval !== keyval || otherMods !== mods;
        });
        if (remaining.length !== active.length) {
            conflicts.push({source, owner: source.title || source.summary || source.key, remaining,
                replaceable: source.editable !== false && source.writable !== false});
        }
    }
    return conflicts;
}

export function conflictMessage(label, conflicts) {
    const readOnly = conflicts.find(conflict => !conflict.replaceable);
    if (readOnly)
        return `${label} is used by “${readOnly.owner}”, which can't be changed here. Press a different shortcut.`;
    const owners = conflicts.map(({owner}) => `“${owner}”`);
    if (owners.length === 1)
        return `${label} is used by ${owners[0]}. Replace it, or press a different shortcut.`;
    return `${label} is used by ${owners.slice(0, -1).join(', ')} and ${owners.at(-1)}. Replace them, or press a different shortcut.`;
}

export function pickCustomPath(paths) {
    const used = new Set(paths);
    for (let index = 0; ; index++) {
        const path = `/org/gnome/settings-daemon/plugins/media-keys/custom-keybindings/custom${index}/`;
        if (!used.has(path))
            return path;
    }
}
