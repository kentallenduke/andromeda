import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

const TRAY = 'andromeda-menu-tray';
const ROW = 'andromeda-menu-tray-row';
const SLOT = 'andromeda-menu-tray-icon';
const EMPTY_SLOT = 'andromeda-menu-tray-no-icon';

// StViewport scrolls the layout's minimum height. Use the natural height so
// rows that grew for Large Text keep their full size on and off screen.
export const TrayRowsLayout = GObject.registerClass(
class TrayRowsLayout extends Clutter.BoxLayout {
    _init() {
        super._init({orientation: Clutter.Orientation.VERTICAL});
    }

    vfunc_get_preferred_height(container, width) {
        const [, natural] = super.vfunc_get_preferred_height(container, width);
        return [natural, natural];
    }
});

function setClass(actor, name, enabled) {
    if (actor.has_style_class_name(name) !== enabled)
        actor[enabled ? 'add_style_class_name' : 'remove_style_class_name'](name);
}

// The stock scroll view owns the slide. Its row viewport paints the tray.
export class MenuTray {
    constructor(menu, styleClass = '') {
        this._menu = menu;
        this._styleClass = styleClass;
        this._watches = new Set();
        this._rows = new Map();
        this._icons = new Set();
        this._hiddenIcons = new Set();
        this._idle = 0;
        this._overlayScrollbars = menu.actor.overlay_scrollbars;
        menu.actor.overlay_scrollbars = true;
        menu.actor.add_style_class_name(TRAY);
        if (styleClass)
            menu.actor.add_style_class_name(styleClass);
        menu.actor.connectObject('destroy', actor => this._clear(actor), this);
        menu.connectObject('open-state-changed', (_menu, open) => {
            if (open)
                this.sync();
        }, this);
        this.sync();
    }

    _queue() {
        if (this._idle)
            return;
        this._idle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._idle = 0;
            this.sync();
            return GLib.SOURCE_REMOVE;
        });
    }

    sync() {
        const watches = new Set();
        const rows = new Map();
        const icons = new Set();
        const hiddenIcons = new Set();
        let hasIcons = false;
        const watch = (actor, ...signals) => {
            if (watches.has(actor))
                return;
            watches.add(actor);
            if (this._watches.has(actor))
                return;
            actor.connectObject(...signals.flatMap(signal => [signal, () => this._queue()]),
                'destroy', () => {
                    this._watches.delete(actor);
                    this._rows.delete(actor);
                    this._icons.delete(actor);
                    this._hiddenIcons.delete(actor);
                    this._queue();
                }, this);
        };
        const findIcon = actor => {
            if (actor instanceof St.Icon) {
                watch(actor, 'notify::visible', 'notify::gicon', 'notify::icon-name');
                return (actor.visible || this._hiddenIcons.has(actor)) && (actor.gicon || actor.icon_name) &&
                    !actor.has_style_class_name('popup-menu-arrow') ? actor : null;
            }
            watch(actor, 'notify::visible', 'child-added', 'child-removed');
            const icons = actor.get_children().map(findIcon);
            return actor.visible ? icons.find(Boolean) : null;
        };
        const collect = (box, visible) => {
            watch(box, 'notify::visible', 'child-added', 'child-removed');
            for (const row of box.get_children()) {
                if (row._delegate instanceof PopupMenu.PopupMenuSection) {
                    collect(row, visible && row.visible);
                } else if (row instanceof PopupMenu.PopupBaseMenuItem && !(row instanceof PopupMenu.PopupSeparatorMenuItem)) {
                    watch(row, 'notify::visible', 'child-added', 'child-removed');
                    const children = row.get_children();
                    const label = row.label_actor ?? row.label;
                    const labelIndex = children.indexOf(label);
                    const ornament = row._ornamentIcon;
                    const ornamentIndex = children.indexOf(ornament);
                    if (ornamentIndex >= 0)
                        watch(ornament, 'notify::visible');
                    const leading = labelIndex < 0 ? [] : children.slice(0, labelIndex)
                        .filter(child => child !== ornament);
                    const leadingIcons = leading.map(child => {
                        const icon = findIcon(child);
                        return icon && child instanceof St.Widget ? child : icon;
                    });
                    const icon = leadingIcons.find(Boolean);
                    // A cleared PopupImageMenuItem still has a leading icon actor.
                    const image = row instanceof PopupMenu.PopupImageMenuItem ? row._icon : null;
                    const emptyIcon = image && leading.includes(image) && (image.visible || this._hiddenIcons.has(image)) &&
                        !image.gicon && !image.icon_name ? image : null;
                    rows.set(row, {icon, emptyIcon, label, labelIndex, ornamentIndex, ornament});
                    hasIcons ||= !!icon && visible && row.visible;
                }
            }
        };
        collect(this._menu.box, true);
        for (const [row, ornament] of this._rows) {
            if (!rows.has(row))
                this._restoreRow(row, ornament);
        }
        const styled = new Map();
        for (const [row, {icon, emptyIcon, label, labelIndex, ornamentIndex, ornament}] of rows) {
            const slot = icon || (hasIcons ? emptyIcon : null);
            if (slot)
                icons.add(slot);
            if (emptyIcon && emptyIcon !== slot)
                hiddenIcons.add(emptyIcon);
            setClass(row, ROW, true);
            setClass(row, EMPTY_SLOT, hasIcons && !slot);
            let movedOrnament = this._rows.get(row);
            if (movedOrnament !== ornament)
                movedOrnament = undefined;
            if (hasIcons && ornamentIndex >= 0 && ornament.visible) {
                if (ornamentIndex < labelIndex) {
                    movedOrnament = ornament;
                    row.set_child_above_sibling(ornament, label);
                }
            } else {
                this._restoreOrnament(row, movedOrnament);
                movedOrnament = undefined;
            }
            styled.set(row, movedOrnament);
        }
        for (const icon of this._icons) {
            if (!icons.has(icon))
                setClass(icon, SLOT, false);
        }
        for (const icon of icons)
            setClass(icon, SLOT, true);
        for (const icon of this._hiddenIcons) {
            if (!hiddenIcons.has(icon))
                icon.show();
        }
        for (const icon of hiddenIcons)
            icon.hide();
        for (const actor of this._watches) {
            if (!watches.has(actor))
                actor.disconnectObject(this);
        }
        this._rows = styled;
        this._icons = icons;
        this._hiddenIcons = hiddenIcons;
        this._watches = watches;
    }

    _restoreOrnament(row, ornament) {
        if (!ornament)
            return;
        const label = row.label_actor ?? row.label;
        const children = row.get_children();
        if (children.includes(ornament) && children.includes(label))
            row.set_child_below_sibling(ornament, label);
    }

    _restoreRow(row, ornament) {
        setClass(row, ROW, false);
        setClass(row, EMPTY_SLOT, false);
        this._restoreOrnament(row, ornament);
    }

    _clear(destroying = null) {
        for (const actor of this._watches)
            actor.disconnectObject(this);
        this._menu.disconnectObject(this);
        if (this._idle)
            GLib.source_remove(this._idle);
        this._idle = 0;
        for (const [row, ornament] of this._rows) {
            if (!destroying?.contains(row))
                this._restoreRow(row, ornament);
        }
        for (const icon of this._icons) {
            if (!destroying?.contains(icon))
                setClass(icon, SLOT, false);
        }
        for (const icon of this._hiddenIcons) {
            if (!destroying?.contains(icon))
                icon.show();
        }
        this._watches.clear();
        this._rows.clear();
        this._icons.clear();
        this._hiddenIcons.clear();
    }

    destroy() {
        this._menu.actor.disconnectObject(this);
        this._clear();
        this._menu.actor.overlay_scrollbars = this._overlayScrollbars;
        this._menu.actor.remove_style_class_name(TRAY);
        if (this._styleClass)
            this._menu.actor.remove_style_class_name(this._styleClass);
    }
}
