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

// Active apps and Quick note stay last, in this order, while only they end the layout: a new tile goes before
// their run at the end. Once the user puts another tile after them, new tiles are appended.
const LAST_TILES = ['background-apps', 'quick-note'];

export function insertTile(order, entry) {
    const rank = id => LAST_TILES.indexOf(id);
    let index = order.length;
    while (index > 0 && rank(order[index - 1].id) > rank(entry.id))
        index--;
    order.splice(index, 0, entry);
}

// Returns the new entries.
export function discoverTiles(layout, ids) {
    const added = [];
    for (const id of ids) {
        if (layout.known.includes(id) || layout.order.some(entry => entry.id === id))
            continue;
        const entry = {id, size: 'wide'};
        insertTile(layout.order, entry);
        layout.known.push(id);
        added.push(entry);
    }
    return added;
}

// The default layout (user, 2026-12-14): two columns with Do Not Disturb and Keep awake as a small pair. Tiles a
// device lacks keep their place for when it appears. VPN and Airplane Mode start in the add list.
const DEFAULT_TILES = [
    ['wired', 'wide'], ['wifi', 'wide'], ['mobile', 'wide'], ['nm-bluetooth', 'wide'], ['bluetooth', 'wide'],
    ['power-mode', 'wide'], ['night-light', 'wide'], ['dark-mode', 'wide'], ['quick-share', 'wide'], ['focus', 'wide'],
    ['dnd', 'small'], ['keyboard-brightness', 'wide'], ['rotation', 'wide'], ['keep-display-on', 'small'],
    ['screenshot', 'wide'], ['background-apps', 'wide'], ['quick-note', 'wide'],
].map(([id, size]) => ({id, size}));
const DEFAULT_REMOVED = ['vpn', 'airplane'];

export function resetTiles(layout, ids, extraIds = []) {
    const listed = DEFAULT_TILES.map(entry => entry.id);
    const others = ids.filter(id => !listed.includes(id) && !DEFAULT_REMOVED.includes(id));
    const defaults = new Set([...ids, ...listed, ...DEFAULT_REMOVED]);
    const available = new Set([...defaults, ...extraIds]);
    const previous = new Set(layout.order.map(entry => entry.id));
    // Forget tiles that lost their slots in Reset so discovery can add them when they return.
    const known = layout.known.filter(id => available.has(id) || !previous.has(id));
    // Active apps and Quick note stay last, after tiles from other extensions.
    const copy = entries => entries.map(entry => ({...entry}));
    return {order: [...copy(DEFAULT_TILES.filter(entry => !LAST_TILES.includes(entry.id))),
        ...others.map(id => ({id, size: 'wide'})), ...copy(DEFAULT_TILES.filter(entry => LAST_TILES.includes(entry.id)))],
        known: [...new Set([...known, ...defaults])]};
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

// The edit grid's slots: four columns, a wide tile takes two and wraps when it doesn't fit.
function packTiles(order, visible) {
    let row = 0;
    let used = 0;
    return order.filter(entry => visible(entry.id)).map(({id, size}) => {
        const span = size === 'small' ? 1 : 2;
        if (used + span > 4) {
            row++;
            used = 0;
        }
        const column = used;
        used += span;
        return {id, row, column, span};
    });
}

// Where a dragged tile goes for the pointer's cell (row and fractional column), or null to leave it. The answer
// must hold when asked again at the same cell: a wide tile can stay under the pointer after it makes room, and
// moving on every motion event would swap the two back and forth.
export function dropAnchor(base, order, id, [row, column], visible) {
    const under = tiles => tiles.find(tile => tile.row === row && column >= tile.column && column < tile.column + tile.span);
    const past = tile => column > tile.column + tile.span / 2;
    const placed = anchor => packTiles(placeTile(base, id, anchor, visible), visible);
    const tiles = packTiles(order, visible);
    const target = under(tiles);
    if (!target || target.id === id)
        return null;
    // First choice: a slot that covers the pointer, nearest to the target.
    const goal = tiles.indexOf(target);
    const forward = tiles.findIndex(tile => tile.id === id) < goal;
    const near = tiles.filter(tile => tile.id !== id)
        .sort((a, b) => Math.abs(tiles.indexOf(a) - goal) - Math.abs(tiles.indexOf(b) - goal));
    for (const tile of near) {
        for (const after of [forward, !forward]) {
            const anchor = {id: tile.id, after};
            if (under(placed(anchor))?.id === id)
                return anchor;
        }
    }
    // Otherwise the pointer's side of the target, unless that brings another answer under the pointer.
    const anchor = {id: target.id, after: past(target)};
    const next = under(placed(anchor));
    return !next || (next.id === target.id && past(next) === anchor.after) ? anchor : null;
}
