import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {wantsLightClass, usesStaticColors, connectShellStyle, disconnectShellStyle} from './shellStyle.js';
import {deferIconScales} from './deskIcon.js';
import {addDeviceHairline, removeDeviceHairline} from './hairline.js';
import {MenuOwner, hasMenuSource, isForeignMenu, isForeignPopup, PANEL_CLASSES} from './menuOwner.js';
import {MenuTray} from './menuTray.js';
import {addSoftShadow, removeSoftShadow} from './softShadow.js';
import {registerGlassProvider, unregisterGlassProvider} from './glassRegistration.js';

const LIGHT_CLASS = 'andromeda-menus-light';
const SHELL_CLASS = 'andromeda-shell';
const STATIC_DARK_CLASS = 'andromeda-static-dark';
const STATIC_LIGHT_CLASS = 'andromeda-static-light';
const MENU_CLASS = 'andromeda-unified-menu';
const FOREIGN_CLASS = 'andromeda-foreign-menu';
const OWNED_CLASS = 'andromeda-owned-menu';
const FLAT_POWER_MODES = 'andromeda-axb35-flat-modes';
const NEXT_POWER_MODE = 'andromeda-axb35-next-mode';
const SEPARATOR_CLASSES = ['popup-separator-menu-item-separator', 'andromeda-menu-group-separator'];

// Menu shape and the no-palette light style outlive the optional popup blur.
export class UnifiedMenus {
    constructor(extension) {
        this._extension = extension;
        this._enabled = false;
    }

    enable() {
        this._enabled = true;
        this._owner = new MenuOwner(this._extension);
        this._owner.enable();
        this._boxes = new Map();
        this._glass = registerGlassProvider(update => {
            for (const {menu} of this._boxes.values())
                this._syncGlass(menu, update);
        });
        this._actors = new Map();
        this._trays = new Map();
        this._hairlines = new Set();
        this._powerLayout = new Map();
        this._powerOsdShadows = new Map();
        this._uiGroup = Main.layoutManager.uiGroup;
        this._hadShellClass = this._uiGroup.has_style_class_name(SHELL_CLASS);
        this._hadLightClass = this._uiGroup.has_style_class_name(LIGHT_CLASS);
        this._uiGroup.add_style_class_name(SHELL_CLASS);
        this._syncStyle();
        connectShellStyle(() => this._syncStyle(), this);

        // Stock Quick Settings shows its menu arrows when the redesign is off.
        const quickSettings = Main.panel.statusArea.quickSettings;
        if (quickSettings)
            this._releaseQuickSettingsIconScales = deferIconScales(quickSettings.menu.actor);

        const prototype = PopupMenu.PopupMenu.prototype;
        this._descriptor = Object.getOwnPropertyDescriptor(prototype, 'open');
        const original = prototype.open;
        const style = this;
        this._open = function (...args) {
            if (style._enabled) {
                style.watch(this);
                style._sharpenSeparators(this.box);
            }
            return original.apply(this, args);
        };
        prototype.open = this._open;
        const submenu = PopupMenu.PopupSubMenu.prototype;
        this._submenuOpenDescriptor = Object.getOwnPropertyDescriptor(submenu, 'open');
        const openSubmenu = submenu.open;
        this._submenuOpen = function (...args) {
            if (style._enabled)
                style._styleSubmenu(this);
            return openSubmenu.apply(this, args);
        };
        submenu.open = this._submenuOpen;
        this._discover(this._uiGroup);
        this._uiGroup.connectObject('child-added', (_group, child) => this._addPowerOsdShadow(child),
            'child-removed', (_group, child) => this._removePowerOsdShadow(child), this);
        for (const child of this._uiGroup.get_children())
            this._addPowerOsdShadow(child);
    }

    _syncStyle() {
        const group = this._uiGroup;
        const staticColors = usesStaticColors();
        const light = wantsLightClass();
        const staticClass = staticColors ? (light ? STATIC_LIGHT_CLASS : STATIC_DARK_CLASS) : null;
        // The generated greeter sheets already select the active variant.
        const lightClass = light && (staticColors || Main.sessionMode.currentMode !== 'gdm');
        const variants = [LIGHT_CLASS, STATIC_DARK_CLASS, STATIC_LIGHT_CLASS];
        const active = [lightClass ? LIGHT_CLASS : null, staticClass].filter(Boolean);
        if (variants.every(name => group.has_style_class_name(name) === active.includes(name)))
            return;
        const classes = group.style_class.split(/\s+/).filter(name => !variants.includes(name));
        group.style_class = [...classes, ...active].join(' ');
    }

    _discover(actor) {
        if (actor instanceof St.Widget && actor.has_style_class_name('popup-menu-content')) {
            // PopupMenu keeps its delegate on the BoxPointer, not on its box.
            let parent = actor;
            while (parent && parent._delegate?.box !== actor)
                parent = parent.get_parent();
            if (parent)
                this.watch(parent._delegate);
        }
        const submenu = actor._delegate;
        if (submenu instanceof PopupMenu.PopupSubMenu && submenu.isOpen)
            this._styleSubmenu(submenu);
        for (const child of actor.get_children())
            this._discover(child);
    }

    watch(menu) {
        const {box} = menu;
        if (!this._actors.has(menu.actor)) {
            this._actors.set(menu.actor, menu.actor.has_style_class_name(OWNED_CLASS));
            menu.actor.connectObject('notify::style-class', () => {
                if (this._boxes.has(menu.box))
                    this._style(menu.box);
            }, 'destroy', () => this._actors.delete(menu.actor), this);
        }
        if (!this._boxes.has(box)) {
            this._boxes.set(box, {menu, unified: box.has_style_class_name(MENU_CLASS),
                foreign: box.has_style_class_name(FOREIGN_CLASS)});
            // Features add panel classes after construction, sometimes while already open.
            box.connectObject('notify::style-class', () => this._style(box),
                'destroy', () => this._boxes.delete(box), this);
            if (box.has_style_class_name('axb35-power-menu'))
                this._stylePowerModes(box);
        }
        this._style(box);
    }

    _stylePowerModes(box) {
        const rows = box.get_children().filter(child => child.has_style_class_name?.('axb35-power-mode'));
        if (!rows.length)
            return;
        // St CSS cannot select adjacent siblings. Mark the rows within the mode group.
        for (const [actor, name] of [[box, FLAT_POWER_MODES], ...rows.slice(1).map(row => [row, NEXT_POWER_MODE])]) {
            if (actor.has_style_class_name(name))
                continue;
            this._powerLayout.set(actor, name);
            actor.add_style_class_name(name);
            actor.connectObject('destroy', () => this._powerLayout.delete(actor), this);
        }
    }

    _addPowerOsdShadow(container) {
        if (!container.has_style_class_name?.('axb35-power-osd-container'))
            return;
        const card = container.get_children().find(child => child.has_style_class_name?.('axb35-power-osd'));
        if (!card || card.get_effect('andromeda-soft-shadow'))
            return;
        const redirect = card.get_offscreen_redirect();
        // The built-in redirect crops the shadow before the bounds effect runs.
        addSoftShadow(card, {radius: 28, flatten: true});
        card.set_offscreen_redirect(0);
        this._powerOsdShadows.set(container, {card, redirect});
        card.connectObject('destroy', () => this._powerOsdShadows.delete(container), this);
    }

    _removePowerOsdShadow(container) {
        const entry = this._powerOsdShadows.get(container);
        if (entry) {
            const {card, redirect} = entry;
            this._powerOsdShadows.delete(container);
            card.disconnectObject(this);
            removeSoftShadow(card);
            card.set_offscreen_redirect(redirect);
        }
    }

    _style(box) {
        const {menu} = this._boxes.get(box);
        // The keyboard's accent popup gets its fill and border from the BoxPointer.
        const accentPopup = menu.actor.has_style_class_name('keyboard-subkeys-boxpointer');
        const foreign = !accentPopup && isForeignMenu(menu);
        const owned = !accentPopup && !foreign;
        const panel = PANEL_CLASSES.some(name => box.has_style_class_name(name));
        for (const [actor, name, wanted] of [[box, MENU_CLASS, owned && !panel],
            [box, FOREIGN_CLASS, foreign], [menu.actor, OWNED_CLASS, owned]]) {
            if (actor.has_style_class_name(name) !== wanted)
                actor[wanted ? 'add_style_class_name' : 'remove_style_class_name'](name);
        }
        if (foreign || accentPopup) {
            for (const [submenu, tray] of this._trays) {
                if (submenu._getTopMenu() === menu) {
                    submenu.actor.disconnectObject(this);
                    tray.destroy();
                    this._trays.delete(submenu);
                }
            }
            for (const actor of [...this._hairlines]) {
                if (!box.contains(actor))
                    continue;
                actor.disconnectObject(this);
                removeDeviceHairline(actor);
                this._hairlines.delete(actor);
            }
        }
        if (this._glass.update)
            this._syncGlass(menu, this._glass.update);
    }

    _syncGlass(menu, update) {
        const {actor, box} = menu;
        // Quick Settings wraps its BoxPointer together with the detail page overlay.
        const pointer = menu._boxPointer;
        // Grouped menus and desktop cards supply their own surfaces, and the media pill's is the album art.
        const plain = actor.has_style_class_name(OWNED_CLASS) && pointer.bin.child === box && !isForeignPopup(menu) &&
            !box.has_style_class_name('chromeos-media-pill-menu') &&
            !actor.has_style_class_name('andromeda-taskbar-app-menu') &&
            !actor.has_style_class_name('andromeda-window-menu') &&
            !actor.has_style_class_name('andromeda-desktop-rev2');
        // A top bar panel grows while it is open, as when Quick Settings turns into its edit page. Capturing the whole
        // column keeps the glass on every frame.
        const captureBounds = rect => {
            if (!PANEL_CLASSES.some(name => box.has_style_class_name(name)))
                return rect;
            const {y, height} = Main.layoutManager.findMonitorForActor(menu.sourceActor) ?? Main.layoutManager.primaryMonitor;
            return {...rect, y, height};
        };
        update(pointer, plain ? () => ({sources: [{actor: box}], flatten: true, menu, captureBounds,
            // Quick Settings has its detail pages beside the BoxPointer.
            ink: menu._overlay ? actor : null, text: menu._overlay ? actor : null}) : null);
    }

    _styleSubmenu(menu) {
        const top = menu._getTopMenu();
        if (menu.actor.has_style_class_name('andromeda-menu-tray') || top.box.has_style_class_name('quick-settings') ||
            top.box.has_style_class_name('andromeda-menu-panel'))
            return;
        if (!hasMenuSource(top) || !Main.panel.contains(top.sourceActor))
            return;
        if (!top.box.has_style_class_name(MENU_CLASS) && !top.actor.has_style_class_name(OWNED_CLASS))
            return;
        this._trays.set(menu, new MenuTray(menu, 'andromeda-unified-tray'));
        menu.actor.connectObject('destroy', () => this._trays.delete(menu), this);
    }

    // Separators are added with items, so look for them each time a menu opens.
    _sharpenSeparators(box) {
        if (!box.has_style_class_name(MENU_CLASS))
            return;
        const walk = actor => {
            if (actor instanceof St.Widget && SEPARATOR_CLASSES.some(name => actor.has_style_class_name(name)) &&
                !this._hairlines.has(actor)) {
                addDeviceHairline(actor);
                this._hairlines.add(actor);
                actor.connectObject('destroy', () => this._hairlines.delete(actor), this);
            }
            for (const child of actor.get_children())
                walk(child);
        };
        walk(box);
    }

    disable() {
        this._enabled = false;
        unregisterGlassProvider(this._glass);
        this._releaseQuickSettingsIconScales?.();
        this._releaseQuickSettingsIconScales = null;
        for (const actor of this._hairlines ?? []) {
            actor.disconnectObject(this);
            removeDeviceHairline(actor);
        }
        this._hairlines?.clear();
        const prototype = PopupMenu.PopupMenu.prototype;
        if (prototype.open === this._open) {
            if (this._descriptor)
                Object.defineProperty(prototype, 'open', this._descriptor);
            else
                delete prototype.open;
        }
        this._open = this._descriptor = null;
        const submenu = PopupMenu.PopupSubMenu.prototype;
        if (submenu.open === this._submenuOpen)
            Object.defineProperty(submenu, 'open', this._submenuOpenDescriptor);
        this._submenuOpen = this._submenuOpenDescriptor = null;
        for (const [menu, tray] of this._trays) {
            menu.actor.disconnectObject(this);
            tray.destroy();
        }
        this._trays.clear();
        disconnectShellStyle(this);
        for (const [box, {unified, foreign}] of this._boxes ?? []) {
            box.disconnectObject(this);
            for (const [actor, name, hadClass] of [[box, MENU_CLASS, unified],
                [box, FOREIGN_CLASS, foreign]])
                actor[hadClass ? 'add_style_class_name' : 'remove_style_class_name'](name);
        }
        this._boxes?.clear();
        for (const [actor, owned] of this._actors ?? []) {
            actor.disconnectObject(this);
            actor[owned ? 'add_style_class_name' : 'remove_style_class_name'](OWNED_CLASS);
        }
        this._actors?.clear();
        for (const [actor, name] of this._powerLayout ?? []) {
            actor.disconnectObject(this);
            actor.remove_style_class_name(name);
        }
        this._powerLayout?.clear();
        this._owner?.disable();
        this._owner = null;
        if (this._uiGroup) {
            this._uiGroup.disconnectObject(this);
            for (const container of this._powerOsdShadows.keys())
                this._removePowerOsdShadow(container);
            for (const [name, hadClass] of [[LIGHT_CLASS, this._hadLightClass], [SHELL_CLASS, this._hadShellClass]]) {
                if (this._uiGroup.has_style_class_name(name) !== hadClass)
                    this._uiGroup[hadClass ? 'add_style_class_name' : 'remove_style_class_name'](name);
            }
            for (const name of [STATIC_DARK_CLASS, STATIC_LIGHT_CLASS]) {
                if (this._uiGroup.has_style_class_name(name))
                    this._uiGroup.remove_style_class_name(name);
            }
        }
        this._uiGroup = null;
    }
}
