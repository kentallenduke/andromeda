import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';

import {isUserSession} from './sessionMode.js';
import {updateIndicator} from './updateIndicator.js';
import {batteryModel} from './batteryModel.js';
import {fullDateText} from './clockFormat.js';
import {HoverTooltip} from './hoverTooltip.js';
import {peripheralTooltipLines} from './peripheralBattery.js';

let active;

export function addTopBarTooltip(actor, text, options) {
    active?._tooltip.add(actor, text, options);
}

export function removeTopBarTooltip(actor) {
    active?._tooltip.remove(actor);
}

export function quickSettingsTooltipText(extension) {
    const features = extension._features;
    const lines = ['Quick Settings'];
    const battery = features.get('battery')?.tooltipText;
    if (battery)
        lines.push(battery);
    if (updateIndicator.due)
        lines.push('Update ready to install');
    if (!Main.sessionMode.isGreeter)
        lines.push(...peripheralTooltipLines(batteryModel.peripherals));
    return lines.join('\n');
}

const PUBLIC_ROLES = ['dateMenu', 'quickSettings', 'keyboard', 'a11y', 'dwellClick'];

export class TopBarTooltips {
    constructor(extension) {
        this._extension = extension;
        this._syncId = 0;
    }

    enable() {
        const panel = Main.panel;
        this._boxes = [panel._leftBox, panel._centerBox, panel._rightBox];
        this._primary = new Set();
        this._menus = new Set();
        this._tooltip = new HoverTooltip({allow: actor => {
            if (panel.menuManager.activeMenu)
                return false;
            return isUserSession(Main.sessionMode) ||
                PUBLIC_ROLES.some(role => panel.statusArea[role] === actor) ||
                actor === panel.statusArea.dateMenu?.container ||
                actor === this._extension._features.get('login-screen')?._a11y;
        }});
        this._tooltip.enable();
        active = this;
        for (const box of this._boxes) {
            box.connectObject('child-added', () => this._queueSync(),
                'child-removed', () => this._queueSync(), this);
        }
        this._sync();
    }

    _queueSync() {
        if (this._syncId)
            return;
        // Stock adds the role and registers its menu after parenting the bin.
        this._syncId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._syncId = 0;
            this._sync();
            return GLib.SOURCE_REMOVE;
        });
    }

    _sync() {
        const actors = new Set();
        for (const box of this._boxes) {
            for (const child of box.get_children()) {
                const actor = child instanceof St.Bin && !(child instanceof St.Button) ? child.child : child;
                if (actor instanceof St.Widget)
                    actors.add(actor);
            }
        }
        for (const actor of this._primary) {
            if (!actors.has(actor)) {
                actor.disconnectObject(this);
                this._tooltip.remove(actor);
                this._primary.delete(actor);
            }
        }
        for (const actor of actors) {
            if (this._primary.has(actor))
                continue;
            this._primary.add(actor);
            this._tooltip.add(actor, () => this._text(actor), {
                wrap: actor === Main.panel.statusArea.dateMenu ||
                    actor === Main.panel.statusArea.dateMenu?.container,
            });
            actor.connectObject('destroy', () => this._primary.delete(actor), this);
            if (actor instanceof PanelMenu.Button)
                actor.connectObject('menu-set', () => this._queueSync(), this);
        }
        const menus = Main.panel.menuManager._menus;
        for (const menu of this._menus) {
            if (!menus.includes(menu)) {
                menu.disconnectObject(this);
                this._menus.delete(menu);
            }
        }
        for (const menu of menus) {
            if (this._menus.has(menu))
                continue;
            this._menus.add(menu);
            menu.connectObject('open-state-changed', (_menu, open) => {
                if (open)
                    this._tooltip.hide();
            }, 'destroy', () => {
                menu.disconnectObject(this);
                this._menus.delete(menu);
            }, this);
        }
    }

    _text(actor) {
        if (Object.hasOwn(actor, '_tooltipName'))
            return actor._tooltipName;
        const status = Main.panel.statusArea;
        if (actor === status.dateMenu)
            return fullDateText();
        if (actor === status.quickSettings)
            return quickSettingsTooltipText(this._extension);
        if (actor === status.keyboard)
            return actor._getCurrentSource()?.displayName || 'Keyboard';
        if (actor === status.activities)
            return null;
        return actor.accessible_name;
    }

    disable() {
        active = null;
        if (this._syncId)
            GLib.source_remove(this._syncId);
        this._syncId = 0;
        for (const emitter of [...this._boxes, ...this._primary, ...this._menus])
            emitter.disconnectObject(this);
        this._tooltip.disable();
        this._tooltip = this._boxes = this._primary = this._menus = null;
    }
}
