import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {TILE_IDS} from './qsTiles.js';

export const tileNames = {
    wifi: 'Wi-Fi', wired: 'Wired', bluetooth: 'Bluetooth', 'nm-bluetooth': 'Bluetooth tethering',
    vpn: 'VPN', mobile: 'Mobile Broadband', airplane: 'Airplane Mode', 'power-mode': 'Power Mode',
    'night-light': 'Night Light', 'dark-mode': 'Dark Mode', dnd: 'Do Not Disturb',
    'keyboard-brightness': 'Keyboard Brightness', rotation: 'Auto Rotate',
    'keep-display-on': 'Keep display on', 'quick-share': 'Swoop Share',
    'background-apps': 'Active apps', 'quick-note': 'Quick Note', focus: 'Focus',
};

export function activateTile(actor, button = 0) {
    // St.Button flips checked before emitting clicked on a real release.
    if (actor.toggle_mode ?? actor.toggleMode)
        actor.checked = !actor.checked;
    actor.emit('clicked', button);
}

let sharedTiles = null;

// QSEdit can force the actor visible while its native availability changes.
export function notifyTileVisibility(actor) {
    if (sharedTiles?.tiles.has(actor)) sharedTiles.emit();
}

class WidgetTiles {
    constructor() {
        this.users = new Set();
        this.tiles = new Map();
        const quickSettings = Main.panel.statusArea.quickSettings;
        this.grid = quickSettings.menu._grid;
        // Andromeda pairs Night Light with brightness, outside the grid.
        this.nightLight = quickSettings._nightLight?.quickSettingsItems?.[0] ?? null;
        this.grid.connectObject('child-added', (_grid, actor) => this.add(actor),
            'child-removed', (_grid, actor) => {
                if (actor !== this.nightLight) this.remove(actor);
            }, 'destroy', () => {
                this.grid = null;
                for (const tile of this.tiles.keys()) tile.disconnectObject(this);
                this.tiles.clear();
                this.emit();
            }, this);
        for (const actor of this.grid.get_children()) this.add(actor);
        if (this.nightLight) this.add(this.nightLight);
    }

    add(actor) {
        const id = TILE_IDS[actor.constructor.name];
        if (!id || this.tiles.has(actor)) return;
        this.tiles.set(actor, id);
        actor.connectObject('notify::checked', () => this.emit(), 'notify::icon-name', () => this.emit(),
            'notify::gicon', () => this.emit(), 'notify::title', () => this.emit(),
            'notify::subtitle', () => this.emit(),
            'notify::visible', () => this.emit(), 'notify::reactive', () => this.emit(),
            'destroy', () => this.remove(actor), this);
        this.emit();
    }

    remove(actor) {
        if (!this.tiles.delete(actor)) return;
        actor.disconnectObject(this);
        if (actor === this.nightLight) this.nightLight = null;
        this.emit();
    }

    rows() {
        const editor = Main.extensionManager?.lookup('andromeda@kent')?.stateObj
            ?._features?.get('quick-settings')?._edit;
        return Object.values(TILE_IDS).flatMap(id => {
            const actor = [...this.tiles].find(([, tileId]) => tileId === id)?.[0];
            return actor ? [{id, actor, title: actor.title?.trim() || tileNames[id],
                subtitle: actor.subtitle?.trim() || '', checked: actor.checked,
                iconName: actor.iconName || actor.icon_name, gicon: actor.gicon,
                visible: editor?.isNativelyVisible(actor) ?? actor.visible}] : [];
        });
    }

    emit() {
        for (const callback of this.users) callback();
    }

    release(callback) {
        this.users.delete(callback);
        if (this.users.size) return;
        this.grid?.disconnectObject(this);
        for (const actor of this.tiles.keys()) actor.disconnectObject(this);
        this.tiles.clear();
        this.nightLight = null;
        sharedTiles = null;
    }
}

export function watchTiles(callback) {
    const source = sharedTiles ??= new WidgetTiles();
    source.users.add(callback);
    let alive = true;
    return {source, destroy: () => {
        if (!alive) return;
        alive = false;
        source.release(callback);
    }};
}

