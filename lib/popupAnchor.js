import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {isDisposed, stable} from './a11y.js';

const anchors = new WeakMap();

// The grid's placeholder already includes the detail overlay in the requested
// height. Lay them out together so a single viewport scrolls and clips both.
const QuickSettingsViewportLayout = GObject.registerClass(
class QuickSettingsViewportLayout extends Clutter.LayoutManager {
    vfunc_get_preferred_width(container, forHeight) {
        return container.get_first_child()?.get_preferred_width(forHeight) ?? [0, 0];
    }

    vfunc_get_preferred_height(container, forWidth) {
        const [, height] = container.get_first_child()?.get_preferred_height(forWidth) ?? [0, 0];
        return [height, height];
    }

    vfunc_allocate(container, box) {
        const [content, overlay] = container.get_children();
        content?.allocate(box);
        overlay?.allocate_available_size(box.x1, box.y1, box.get_width(), box.get_height());
    }
});

export function resetPopupAnchor(menu) {
    const anchor = anchors.get(menu);
    if (!anchor)
        return false;
    anchor.reset();
    return true;
}

// Keep the stock menu and its manager. Keep the secondary placement through
// the closing animation.
export class PopupAnchor {
    get anchor() {
        return this._active?.anchor ?? null;
    }

    // `arrowSide` is the menu's side that faces the anchor; BoxPointer flips it when there is no room.
    openOn(menuButton, anchorActor, monitorIndex, {arrowSide: side = St.Side.TOP} = {}) {
        const monitor = Main.layoutManager.monitors[monitorIndex];
        if (!monitor || !anchorActor.mapped)
            return;
        const {menu} = menuButton;
        const pointer = menu?._boxPointer;
        if (!pointer)
            return;
        if (menu.isOpen && this.anchor === anchorActor && Main.panel.menuManager.activeMenu === menu) {
            menu.toggle();
            return;
        }
        this.reset();
        if (this._active)
            return;
        if (menu.isOpen || pointer.mapped)
            menu.close({animate: false, deferForUnmap: false});
        if (menu.isOpen || pointer.mapped)
            return;

        const arrowSide = pointer._userArrowSide;
        // In QS the actor is a zero-size grab wrapper. Calendar uses the pointer
        // itself as its menu actor.
        const sizingActor = menu._overlay ? pointer : menu.actor;
        const style = sizingActor.get_style();
        const theme = St.ThemeContext.get_for_stage(global.stage);
        const active = this._active = {menu, pointer, sizingActor, arrowSide, style, anchor: anchorActor,
            source: menu.sourceActor, opening: true, monitor, theme};
        anchors.set(menu, this);
        const queueHeight = () => this._queueMaxHeight(active);
        global.display.connectObject('workareas-changed', queueHeight, active);
        theme.connectObject('notify::scale-factor', queueHeight, 'changed', queueHeight, active);
        const destroy = actor => this._release(actor);
        for (const actor of new Set([menu.actor, pointer]))
            actor.connectObject('destroy', destroy, active);
        // A queued resize must not read an anchor that is gone.
        anchorActor.connectObject('destroy', () => {
            if (active.heightId)
                GLib.source_remove(active.heightId);
            active.heightId = 0;
            active.anchorGone = true;
        }, active);
        menu.connectObject('open-state-changed', (_menu, open) => {
            if (open && !active.opening) {
                // A primary open can interrupt the closing animation.
                this._restore(false);
            } else if (open) {
                this._setMaxHeight(active);
                menuButton.remove_style_pseudo_class('active');
                anchorActor.add_style_pseudo_class('checked');
            } else {
                if (!isDisposed(anchorActor))
                    anchorActor.remove_style_pseudo_class('checked');
                if (!pointer.visible)
                    this._queueRestore();
                else if (sizingActor === menu.actor)
                    sizingActor.set_style(active.anchorStyle);
            }
        }, 'menu-closed', () => this._queueRestore(), 'destroy', () => this._release(menu.actor), active);

        // Stock QS has no scroll container for the grid and its detail overlay.
        if (sizingActor !== menu.actor)
            this._installViewport(active);
        menu.sourceActor = anchorActor;
        // Before menu.open(): BoxPointer.open slides in from the side it has then.
        pointer.updateArrowSide(side);
        pointer.setPosition(anchorActor, menu._arrowAlignment);
        try {
            menu.open();
        } finally {
            active.opening = false;
            if (!menu.isOpen && !pointer.mapped)
                this._restore();
        }
    }

    _installViewport(active) {
        const {menu: {actor, box, _overlay: overlay}, pointer} = active;
        const scroll = stable(new St.ScrollView({overlay_scrollbars: true, x_expand: true,
            hscrollbar_policy: St.PolicyType.NEVER, vscrollbar_policy: St.PolicyType.AUTOMATIC}));
        const viewport = stable(new St.Viewport({layout_manager: new QuickSettingsViewportLayout()}));
        const content = stable(new St.BoxLayout({orientation: box.orientation}));
        const {X, Y} = Clutter.BindCoordinate;
        const constraints = overlay.get_constraints().filter(constraint =>
            constraint instanceof Clutter.BindConstraint
                ? constraint.source === pointer && [X, Y].includes(constraint.coordinate)
                : constraint._source === pointer);
        active.viewport = {scroll, viewport, content, overlayIndex: actor.get_children().indexOf(overlay),
            constraints: constraints.map(c => [c, c.enabled])};
        for (const constraint of constraints)
            constraint.enabled = false;
        for (const child of box.get_children()) {
            const visible = child.visible;
            box.remove_child(child);
            content.add_child(child);
            child.visible = visible;
        }
        actor.remove_child(overlay);
        viewport.add_child(content);
        viewport.add_child(overlay);
        scroll.set_child(viewport);
        box.add_child(scroll);
    }

    _removeViewport(active) {
        const {menu: {actor, box, _overlay: overlay}} = active;
        const {scroll, viewport, content, constraints, overlayIndex} = active.viewport;
        viewport.remove_child(overlay);
        actor.insert_child_at_index(overlay, overlayIndex);
        for (const [constraint, enabled] of constraints)
            constraint.enabled = enabled;
        for (const child of content.get_children()) {
            const visible = child.visible;
            content.remove_child(child);
            box.insert_child_below(child, scroll);
            child.visible = visible;
        }
        scroll.destroy();
    }

    _setMaxHeight(active) {
        const {menu, sizingActor: actor, style, anchor, monitor, theme} = active;
        const area = Main.layoutManager.getWorkAreaForMonitor(monitor.index);
        const scale = theme.scale_factor;
        // Resolve theme margins before reading them.
        actor.ensure_style();
        let height = area.height - actor.margin_top - actor.margin_bottom;
        const quickSettings = actor !== menu.actor;
        if (quickSettings) {
            const node = actor.get_theme_node();
            const bottom = anchor.get_transformed_extents().get_bottom_right().y;
            const gap = node.get_length('-boxpointer-gap');
            const insets = [St.Side.TOP, St.Side.BOTTOM].reduce((sum, side) =>
                sum + node.get_padding(side) + node.get_border_width(side), 0);
            height -= Math.max(0, bottom + gap - area.y) + insets;
        }
        const maxHeight = Math.max(1, quickSettings ? Math.floor(height / scale) : Math.round(height / scale));
        const declarations = (style ?? '').split(';').map(part => part.trim())
            .filter(part => part && !/^max-height\s*:/i.test(part) &&
                !(quickSettings && /^min-height\s*:/i.test(part)));
        if (quickSettings)
            declarations.push('min-height: 0');
        declarations.push(`max-height: ${maxHeight}px`);
        active.anchorStyle = `${declarations.join('; ')};`;
        if (actor.get_style() !== active.anchorStyle)
            actor.set_style(active.anchorStyle);
    }

    _queueMaxHeight(active) {
        if (!active.menu.isOpen || active.heightId || active.anchorGone)
            return;
        active.heightId = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            active.heightId = 0;
            if (active.menu.isOpen && !active.anchorGone && !isDisposed(active.anchor) && active.anchor.mapped &&
                Main.layoutManager.monitors[active.monitor.index] === active.monitor)
                this._setMaxHeight(active);
            return GLib.SOURCE_REMOVE;
        });
    }

    _queueRestore() {
        if (this._restoreId)
            return;
        this._restoreId = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            this._restoreId = 0;
            const active = this._active;
            if (active && !active.menu.isOpen && !active.pointer.visible)
                this._restore();
            return GLib.SOURCE_REMOVE;
        });
    }

    _release(destroying = null) {
        if (this._restoreId) {
            GLib.source_remove(this._restoreId);
            this._restoreId = 0;
        }
        const active = this._active;
        this._active = null;
        if (!active)
            return;
        const {menu, pointer, anchor, source} = active;
        anchors.delete(menu);
        global.display.disconnectObject(active);
        active.theme.disconnectObject(active);
        if (active.heightId)
            GLib.source_remove(active.heightId);
        menu.disconnectObject(active);
        for (const actor of new Set([menu.actor, pointer])) {
            if (actor !== destroying)
                actor.disconnectObject(active);
        }
        if (destroying)
            menu.sourceActor = source;
        if (!active.anchorGone && !isDisposed(anchor)) {
            anchor.disconnectObject(active);
            anchor.remove_style_pseudo_class('checked');
        }
        return active;
    }

    _restore(restoreStyle = true) {
        const active = this._release();
        if (!active)
            return;
        const {menu, pointer, arrowSide, sizingActor, style, source} = active;
        if (active.viewport)
            this._removeViewport(active);
        menu.sourceActor = source;
        pointer.updateArrowSide(arrowSide);
        // CalendarFeature owns the alignment, including when its setting changes.
        pointer.setPosition(source, menu._arrowAlignment);
        if (restoreStyle || sizingActor !== menu.actor)
            sizingActor.set_style(style);
    }

    reset() {
        const active = this._active;
        if (!active)
            return;
        // Callers have left the unmap stack. Finish the close and release the
        // grab before restoring the viewport and source, even with both bars hidden.
        const {menu, pointer} = active;
        menu.close({animate: false, deferForUnmap: false});
        if (this._active === active && !menu.isOpen && !pointer.visible)
            this._restore();
    }
}
