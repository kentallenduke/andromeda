import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import St from 'gi://St';

import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {addSoftShadow} from './softShadow.js';
import {trackDesktopMenuFocus} from './desktopMenuFocus.js';
import {glassFor, registerGlassProvider, unregisterGlassProvider} from './glassRegistration.js';
import {MenuMotion} from './menuMotion.js';
import {MenuCardShadows} from './menuCardShadows.js';
import {RevealBounds} from './roundedClip.js';

const MENU_CARD_CLASSES = ['andromeda-desktop-menu-card', 'andromeda-desktop-menu-first',
    'andromeda-desktop-menu-last', 'andromeda-desktop-menu-group-gap',
    'andromeda-desktop-menu-no-icon', 'andromeda-desktop-menu-separator'];

export function menuItemHasIcon(item) {
    const walk = actor => {
        if (!actor.visible || (actor instanceof St.Widget &&
            actor.has_style_class_name('andromeda-app-menu-check')))
            return false;
        if (actor instanceof St.Icon && (actor.gicon || actor.icon_name) &&
            !actor.has_style_class_name('popup-menu-arrow') &&
            (actor !== item._ornamentIcon || actor.has_style_class_name('andromeda-desktop-menu-icon')))
            return true;
        return actor.get_children().some(walk);
    };
    return item.get_children().some(walk);
}

export function setMenuItemIcon(item, gicon, iconSize = 24) {
    if (!item._andromedaIcon) {
        item._andromedaIcon = new St.Icon({style_class: 'andromeda-desktop-menu-icon', icon_size: iconSize,
            y_align: Clutter.ActorAlign.CENTER});
        item.insert_child_below(item._andromedaIcon, item.label);
    }
    item._andromedaIcon.gicon = gicon;
}

// Shared by the desktop menu and shelf app menus; dimensions live in the stylesheet.
function roundMenuGroup(items) {
    for (const item of items) {
        item.add_style_class_name('andromeda-desktop-menu-card');
        item.remove_style_class_name('andromeda-desktop-menu-first');
        item.remove_style_class_name('andromeda-desktop-menu-last');
    }
    items[0]?.add_style_class_name('andromeda-desktop-menu-first');
    items.at(-1)?.add_style_class_name('andromeda-desktop-menu-last');
}

export function addGroupedMenuShadow(menu) {
    if (!menu.actor.has_style_class_name('andromeda-taskbar-app-menu'))
        addSoftShadow(menu.box, {radius: 28});
}

// AppMenu's logical groups cross section boundaries; insert a sibling hairline rather
// than drawing a border through the first row's hover pill.
function syncMenuGroupSeparators(separators, groups) {
    const starts = groups.filter(group => group.length).slice(1).map(group => group[0]);
    for (const [item, separator] of separators) {
        if (!starts.includes(item) || separator.get_parent() !== item.get_parent())
            separator.destroy();
    }
    for (const item of starts) {
        if (separators.has(item))
            continue;
        const separator = new St.Widget({style_class: 'andromeda-menu-group-separator'});
        separators.set(item, separator);
        separator.connectObject('destroy', () => separators.delete(item), separator);
        item.get_parent().insert_child_below(separator, item);
    }
}

// Own the shared surface, row shapes, separators and deferred visibility updates.
// AppMenu supplies its cross-section groups; plain popups supply fixed row groups.
export class GroupedMenu {
    constructor(menu, {regroup = null, enabled = () => true, getPivot = null} = {}) {
        this._menu = menu;
        this._regroup = regroup;
        this._groups = [];
        this._actors = new Set();
        this._containers = new Set([menu.box]);
        this._separators = new Map();
        this._rows = new Set();
        this._later = 0;
        this._destroyed = false;
        menu.actor.add_style_class_name('andromeda-taskbar-app-menu');
        this._motion = new MenuMotion(menu, {enabled: () => !this._destroyed && enabled(), getPivot});
        menu._boxPointer.bin.set_child(null);
        this.surface = new AppMenuSurface(menu.box);
        menu._boxPointer.bin.set_child(this.surface);
        this._glass = registerGlassProvider(update => this._syncGlass(update));
        trackDesktopMenuFocus(menu, this.surface);
        menu.connectObject('open-state-changed', (_menu, open) => {
            if (open)
                this.queue();
            else
                this.cancel();
        }, this.surface);
        this.surface.connect('destroy', () => this.destroy());
        this.watch(menu.box);
    }

    watch(actor, children = false) {
        if (children)
            this._containers.add(actor);
        if (this._actors.has(actor))
            return;
        this._actors.add(actor);
        actor.connectObject('notify::visible', () => this.queue(), 'destroy', () => {
            this._actors.delete(actor);
            this._containers.delete(actor);
            this._rows.delete(actor);
            this._groups = this._groups.map(rows => rows.filter(row => row !== actor));
            this.surface.forgetActor(actor);
            this.queue();
        }, this.surface);
        if (!this._containers.has(actor) && !(actor._delegate instanceof PopupMenu.PopupMenuSection))
            return;
        actor.connectObject('child-added', (_box, child) => {
            this.watch(child);
            this.queue();
        }, 'child-removed', () => this.queue(), this.surface);
        for (const child of actor.get_children())
            this.watch(child);
    }

    queue() {
        if (this._destroyed || !this._menu.isOpen || this._later)
            return;
        // AppMenu also rebuilds section children in a Meta later.
        this._later = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._later = 0;
            if (this._regroup)
                this._regroup();
            else
                this.setGroups(this._groups);
            return GLib.SOURCE_REMOVE;
        });
    }

    cancel() {
        if (this._later)
            global.compositor.get_laters().remove(this._later);
        this._later = 0;
    }

    setGroups(groups, {contentActors = []} = {}) {
        this._groups = groups;
        for (const item of this._rows) {
            for (const name of MENU_CARD_CLASSES)
                item.remove_style_class_name(name);
        }
        this._rows = new Set(groups.flat());
        const visible = item => {
            for (let actor = item; actor !== this._menu.box; actor = actor.get_parent()) {
                if (!actor?.visible || !actor.get_parent())
                    return false;
            }
            return true;
        };
        const rows = groups.map(group => group.filter(item => {
            this.watch(item);
            if (item instanceof PopupMenu.PopupSeparatorMenuItem) {
                item.add_style_class_name('andromeda-desktop-menu-separator');
                return false;
            }
            if (!contentActors.includes(item) && !item.has_style_class_name('andromeda-menu-tray-row') &&
                !menuItemHasIcon(item))
                item.add_style_class_name('andromeda-desktop-menu-no-icon');
            return visible(item);
        }));
        let hasContent = false;
        for (const group of rows) {
            if (!group.length)
                continue;
            // Custom card content supplies its own interactive children and geometry.
            roundMenuGroup(group.filter(item => !contentActors.includes(item)));
            if (hasContent)
                group[0].add_style_class_name('andromeda-desktop-menu-group-gap');
            hasContent = true;
        }
        syncMenuGroupSeparators(this._separators, rows);
        this.surface.setGroups(rows, this._glass.update ? count => this._syncGlass(this._glass.update, count) : null);
    }

    _syncGlass(update, count = this.surface._backings.length) {
        const host = this._menu._boxPointer;
        const {surface} = this;
        const sources = () => surface._backings.slice(0, count)
            .map((actor, i) => ({actor, shadow: surface._shadows.actors[i]}));
        const effect = glassFor(host);
        if (effect)
            effect.setSources(sources());
        else
            update(host, () => ({sources: sources(), flatten: true, ink: surface, lifetime: surface}));
    }

    destroy() {
        if (this._destroyed)
            return;
        this._destroyed = true;
        this.cancel();
        unregisterGlassProvider(this._glass);
        this._motion.destroy();
        this.surface.releaseShadows();
        for (const actor of this._actors)
            actor.disconnectObject(this.surface);
        this._actors.clear();
        for (const separator of this._separators.values())
            separator.destroy();
        this._separators.clear();
        this._rows.clear();
        this._containers.clear();
        this._groups = [];
        this._menu.actor.disconnectObject(this.surface);
        this._menu.disconnectObject(this.surface);
    }
}

const AppMenuSurface = GObject.registerClass(
class AppMenuSurface extends St.Widget {
    _init(menuBox) {
        super._init();
        this.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._menuBox = menuBox;
        this._groupRows = [];
        this._backings = [];
        this._shadows = new MenuCardShadows(this, 0);
        // Bound overflowing stock submenu content before any opacity offscreen,
        // while the shadow siblings retain their complete paint volumes.
        this._contentBounds = new RevealBounds();
        menuBox.add_effect(this._contentBounds);
        this.add_child(menuBox);
    }

    setGroups(groups, syncGlass) {
        this._groupRows = groups.filter(rows => rows.length > 0);
        const count = this._groupRows.length;
        const previous = this._backings.length;
        if (previous > count)
            syncGlass?.(count);
        this._shadows.resize(count);
        while (this._backings.length > count)
            this._backings.pop().destroy();
        while (this._backings.length < count) {
            const backing = new St.Widget({style_class: 'andromeda-app-menu-group'});
            backing.add_accessible_state(Atk.StateType.HORIZONTAL);
            this.insert_child_below(backing, this._menuBox);
            this._backings.push(backing);
        }
        if (previous < count)
            syncGlass?.(count);
        this.queue_relayout();
    }

    forgetActor(actor) {
        this._groupRows = this._groupRows.map(rows => rows.filter(row => row !== actor));
    }

    vfunc_get_preferred_width(height) {
        return this._menuBox.get_preferred_width(height);
    }

    vfunc_get_preferred_height(width) {
        return this._menuBox.get_preferred_height(width);
    }

    _rowBounds(row) {
        const rect = new Clutter.ActorBox({x1: 0, y1: 0,
            x2: row.allocation.get_width(), y2: row.allocation.get_height()});
        for (let actor = row; actor !== this._menuBox; actor = actor.get_parent()) {
            if (!actor?.visible || !actor.get_parent())
                return null;
            const parent = actor.get_parent();
            // Read stored boxes only, after allocating the stock content. ScrollView
            // keeps the full child height while its viewport animates open/closed.
            const allocation = actor.allocation;
            const x = allocation.x1 - (parent instanceof St.ScrollView ? parent.hadjustment.value : 0);
            const y = allocation.y1 - (parent instanceof St.ScrollView ? parent.vadjustment.value : 0);
            rect.x1 += x;
            rect.x2 += x;
            rect.y1 += y;
            rect.y2 += y;
            if (parent.clip_to_allocation) {
                rect.x1 = Math.max(0, rect.x1);
                rect.y1 = Math.max(0, rect.y1);
                rect.x2 = Math.min(parent.allocation.get_width(), rect.x2);
                rect.y2 = Math.min(parent.allocation.get_height(), rect.y2);
            }
            if (rect.x2 <= rect.x1 || rect.y2 <= rect.y1)
                return null;
        }
        return rect;
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const [width, height] = box.get_size();
        this._menuBox.allocate(new Clutter.ActorBox({x1: 0, y1: 0, x2: width, y2: height}));
        const bounds = this._groupRows.map(rows => {
            const rects = rows.map(row => this._rowBounds(row)).filter(Boolean);
            return rects.length ? new Clutter.ActorBox({
                x1: Math.min(...rects.map(rect => rect.x1)), y1: Math.min(...rects.map(rect => rect.y1)),
                x2: Math.max(...rects.map(rect => rect.x2)), y2: Math.max(...rects.map(rect => rect.y2)),
            }) : null;
        });
        this._shadows.allocate(bounds.map(rect => ({rect})));
        // setGroups owns the backings; rows can change before the regroup later runs.
        for (const [i, backing] of this._backings.entries())
            backing.allocate(bounds[i] ?? new Clutter.ActorBox());
    }

    releaseShadows() {
        this._shadows.destroy();
        if (this._contentBounds)
            this._menuBox.remove_effect(this._contentBounds);
        this._contentBounds = null;
    }
});
