// The saved catalog outlives devices and extensions that temporarily disappear.
export const TILE_IDS = {
    NMWirelessToggle: 'wifi', NMWiredToggle: 'wired', BluetoothToggle: 'bluetooth',
    NMBluetoothToggle: 'nm-bluetooth', NMVpnToggle: 'vpn', NMModemToggle: 'mobile',
    RfkillToggle: 'airplane', PowerProfilesToggle: 'power-mode', NightLightToggle: 'night-light',
    DarkModeToggle: 'dark-mode', DoNotDisturbToggle: 'dnd',
    KeyboardBrightnessToggle: 'keyboard-brightness', RotationToggle: 'rotation',
    ActiveAppsToggle: 'background-apps',
    QuickNoteToggle: 'quick-note',
    FocusToggle: 'focus',
    KeepDisplayOnToggle: 'keep-display-on',
    QuickShareToggle: 'quick-share',
};

export const TILE_NAMES = {
    wifi: 'Wi-Fi', wired: 'Wired', bluetooth: 'Bluetooth', 'nm-bluetooth': 'Bluetooth tethering',
    vpn: 'VPN', mobile: 'Mobile Broadband', airplane: 'Airplane Mode', 'power-mode': 'Power Mode',
    'night-light': 'Night Light', 'dark-mode': 'Dark Mode', dnd: 'Do Not Disturb',
    'keyboard-brightness': 'Keyboard Brightness', rotation: 'Auto Rotate',
    screenshot: 'Screenshot', 'background-apps': 'Active apps', 'quick-note': 'Quick note',
    focus: 'Focus', 'keep-display-on': 'Keep awake', 'quick-share': 'Swoop Share',
};

export function readTileLayout(value) {
    try {
        const parsed = JSON.parse(value);
        if (!Array.isArray(parsed.order) || !Array.isArray(parsed.known))
            return null;
        const seen = new Set();
        const order = parsed.order.filter(entry => {
            if (!entry || typeof entry.id !== 'string' || !entry.id || seen.has(entry.id))
                return false;
            seen.add(entry.id);
            return true;
        }).map(({id, size}) => ({id, size: size === 'small' ? 'small' : 'wide'}));
        return {order, known: [...new Set([...parsed.known.filter(id => typeof id === 'string'),
            ...order.map(entry => entry.id)])]};
    } catch {
        return null;
    }
}

export function discoverTiles(layout, ids) {
    let changed = false;
    for (const id of ids) {
        if (layout.known.includes(id) || layout.order.some(entry => entry.id === id))
            continue;
        layout.order.push({id, size: 'wide'});
        layout.known.push(id);
        changed = true;
    }
    return changed;
}

export function resetTiles(layout, ids) {
    return {order: ids.map(id => ({id, size: 'wide'})),
        known: [...new Set([...layout.known, ...ids])]};
}

// Only the dragged tile moves. If the visible order stays the same, keep
// its original position relative to any hidden entries as well.
export function placeTile(base, id, anchor, visible, size = null) {
    const from = base.findIndex(entry => entry.id === id);
    if (from < 0)
        return base;
    const home = size && size !== base[from].size
        ? base.map((entry, index) => index === from ? {...entry, size} : entry)
        : base;
    if (!anchor || !visible(id) || !visible(anchor.id))
        return home;
    const rest = home.filter((_entry, index) => index !== from);
    const to = rest.findIndex(entry => entry.id === anchor.id);
    if (to < 0)
        return home;
    rest.splice(to + Number(!!anchor.after), 0, home[from]);
    const shown = order => order.filter(entry => visible(entry.id));
    const original = shown(home);
    return shown(rest).every((entry, index) => entry === original[index]) ? home : rest;
}
