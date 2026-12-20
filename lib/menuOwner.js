import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Panel from 'resource:///org/gnome/shell/ui/panel.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {AXB35_POWER_UUID} from './panelOrder.js';

// Panels keep our styling, including rows and submenus added by extensions.
export const PANEL_CLASSES = ['quick-settings', 'chromeos-notifications-menu', 'chromeos-calendar-menu',
    'chromeos-tote-menu', 'chromeos-tote-item-menu', 'chromeos-media-pill-menu', 'andromeda-system-tray',
    'andromeda-window-menu-column', 'andromeda-panel-overflow', 'andromeda-desk-label-menu',
    'andromeda-agents-menu', 'andromeda-control-card', 'andromeda-menu-panel'];
const STOCK_ROLES = new Set(['activities', 'quickSettings', 'dateMenu', 'a11y', 'keyboard',
    'dwellClick', 'screenRecording', 'screenSharing']);
const OWNED = Symbol('stock or Andromeda');
let active = null;

// Use the install directory's uuid, including symlinked user installations.
function callerUuid(stack, ownUuid) {
    for (const frame of stack.split('\n')) {
        const match = frame.match(/\/gnome-shell\/extensions\/([^/]+)\/([^\s:)]+)/);
        if (!match || match[1] === ownUuid && match[2] === 'lib/menuOwner.js')
            continue; // our instrumentation frame precedes the actual caller
        return match[1];
    }
    return null;
}

export function hasMenuSource(menu) {
    return !!menu.sourceActor && !menu._sourceActorDestroyed;
}

export function isForeignMenu(menu) {
    if (!active || !menu)
        return false;
    if (PANEL_CLASSES.some(name => menu.box?.has_style_class_name(name)))
        return false;
    let foreignIndicator = false;
    if (hasMenuSource(menu)) {
        const companion = Main.panel.statusArea[AXB35_POWER_UUID];
        if (companion && menu.sourceActor === companion && menu.box?.has_style_class_name('axb35-power-menu'))
            return false;
        const stockIndicators = [];
        for (const role of STOCK_ROLES) {
            const indicator = Main.panel.statusArea[role];
            if (indicator)
                stockIndicators.push(indicator, indicator.container);
        }
        for (let actor = menu.sourceActor; actor; actor = actor.get_parent()) {
            if (stockIndicators.includes(actor) || active._indicators.get(actor) === OWNED)
                return false;
            foreignIndicator ||= active._indicators.has(actor);
        }
    }
    return foreignIndicator || active._menus.has(menu) && active._menus.get(menu) !== OWNED;
}

// A menu that an extension opens from a stock or Andromeda button, next to the button's own menu.
export function isForeignPopup(menu) {
    return !!active?._menus.has(menu) && active._menus.get(menu) !== OWNED && menu.sourceActor?.menu !== menu;
}

export class MenuOwner {
    constructor(extension) {
        this._extension = extension;
        this._enabled = false;
    }

    enable() {
        this._enabled = true;
        this._menus = new WeakMap();
        this._indicators = new WeakMap();
        this._hooks = [];
        active = this;
        // UnifiedMenus starts before any Andromeda indicators are added.
        for (const [role, indicator] of Object.entries(Main.panel.statusArea)) {
            if (!STOCK_ROLES.has(role))
                this._markIndicator(indicator, null);
        }
        const owner = this;
        this._patch(PopupMenu.PopupMenuBase.prototype, 'addMenuItem', original => function (...args) {
            if (owner._enabled && !owner._menus.has(this)) {
                // Later extension rows cannot take ownership of a stock or Andromeda menu.
                const uuid = callerUuid(new Error().stack, owner._extension.uuid);
                owner._menus.set(this, !uuid || uuid === owner._extension.uuid ? OWNED : uuid);
            }
            return original.apply(this, args);
        });
        this._patch(Panel.Panel.prototype, 'addToStatusArea', original => function (role, indicator, ...args) {
            if (!owner._enabled)
                return original.call(this, role, indicator, ...args);
            const uuid = callerUuid(new Error().stack, owner._extension.uuid);
            const result = original.call(this, role, indicator, ...args);
            owner._markIndicator(indicator, !uuid || uuid === owner._extension.uuid ? OWNED : uuid);
            return result;
        });
    }

    _markIndicator(indicator, uuid) {
        this._indicators.set(indicator, uuid);
        if (indicator.container)
            this._indicators.set(indicator.container, uuid);
    }

    _patch(prototype, method, wrap) {
        const descriptor = Object.getOwnPropertyDescriptor(prototype, method);
        const wrapped = wrap(prototype[method]);
        this._hooks.push({prototype, method, descriptor, wrapped});
        prototype[method] = wrapped;
    }

    disable() {
        this._enabled = false;
        if (active === this)
            active = null;
        for (const {prototype, method, descriptor, wrapped} of this._hooks ?? []) {
            if (prototype[method] !== wrapped)
                continue;
            if (descriptor)
                Object.defineProperty(prototype, method, descriptor);
            else
                delete prototype[method];
        }
        this._hooks = [];
        this._menus = this._indicators = null;
    }
}
