import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

import {InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';

import {holdStable, stable} from './a11y.js';
import {barSizeFor, effectiveBarSetting} from './barSize.js';
import {topBarHighlightHeight} from './topBarHeight.js';

const PanelEdgePick = GObject.registerClass(
class PanelEdgePick extends Clutter.Effect {
    _init(edges) {
        super._init();
        this._edges = edges;
    }

    vfunc_pick(context) {
        super.vfunc_pick(context);
        this._edges._pick(context);
    }
});

// Keep the visual inset, but let the edge buttons own the empty strip.
// ButtonBox only measures/allocates its first child. A second, unpainted child
// extends its picking area without changing its content, background or radius.
// Being a descendant also preserves the stock click/touch gestures, hover and
// popup source-actor checks; no synthetic events or duplicate menu toggles.
export class PanelEdges {
    constructor(settings) {
        this._settings = settings;
        this._enabled = false;
    }

    enable() {
        this._enabled = true;
        this._edges = [];
        this._watched = new Set();
        this._groups = [Main.panel._leftBox, Main.panel._rightBox];
        const injections = this._injections = new InjectionManager();
        const edges = this;
        const panel = Main.panel;
        const prototype = Object.getPrototypeOf(panel);
        const theme = this._theme = St.ThemeContext.get_for_stage(global.stage);
        // stock: ui/panel.js Panel
        injections.overrideMethod(prototype, 'vfunc_get_preferred_height', original => function (forWidth) {
            const [minimum, natural] = original.call(this, forWidth);
            if (!edges._enabled || edges._injections !== injections || this !== panel)
                return [minimum, natural];
            // Stock ButtonBox measures only its child, skipping the pill's CSS minimum and borders.
            const node = this.get_theme_node();
            const height = topBarHighlightHeight(node, theme.scale_factor) + 2 * node.get_length('-andromeda-highlight-inset');
            return [Math.max(minimum, height), Math.max(natural, height)];
        });
        // stock: ui/panel.js Panel
        injections.overrideMethod(prototype, 'vfunc_allocate', original => function (box) {
            original.call(this, box);
            if (edges._enabled && edges._injections === injections && this === Main.panel)
                edges._allocate(box.get_width(), box.get_height());
        });
        const navigate = button => this._enabled && this._injections === injections &&
            panel.contains(button) && button.get_text_direction() === Clutter.TextDirection.RTL &&
            this._navigateRTL(button);
        injections.overrideMethod(PanelMenu.Button.prototype, '_onMenuKeyPress', original => function (...args) {
            if (navigate(this))
                return Clutter.EVENT_STOP;
            return original.apply(this, args);
        });
        this._pickEffect = new PanelEdgePick(this);
        this._pickEffect.enabled = panel.get_text_direction() === Clutter.TextDirection.RTL;
        panel.add_effect(this._pickEffect);
        panel.connectObject('notify::text-direction', () => {
            this._pickEffect.enabled = panel.get_text_direction() === Clutter.TextDirection.RTL;
            this._queueSync();
        }, this);
        for (const group of this._groups) {
            group.connectObject('child-added', () => this._queueSync(),
                'child-removed', () => this._queueSync(), this);
        }
        const syncBarSize = () => this._syncBarSize();
        this._settings.connectObject('changed::bar-size', syncBarSize, this);
        Main.layoutManager.connectObject('monitors-changed', syncBarSize, this);
        theme.connectObject('notify::scale-factor', syncBarSize, this);
        Main.sessionMode.connectObject('updated', () => {
            this._syncBarSize();
            this._queueSync();
        }, this);
        this._syncBarSize();
        this._sync();
    }

    _syncBarSize() {
        const monitor = Main.layoutManager.primaryMonitor;
        const setting = effectiveBarSetting(this._settings, Main.sessionMode.currentMode);
        if (monitor && barSizeFor(setting, monitor) === 'compact')
            Main.panel.add_style_class_name('andromeda-compact');
        else
            Main.panel.remove_style_class_name('andromeda-compact');
    }

    _queueSync() {
        if (!this._enabled || this._syncId)
            return;
        // Panel and clockPosition reparent stock actors during mode changes.
        this._syncId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._syncId = 0;
            this._sync();
            return GLib.SOURCE_REMOVE;
        });
    }

    _isLeft(side) {
        return (side === 0) !== (Main.panel.get_text_direction() === Clutter.TextDirection.RTL);
    }

    _button(group, left) {
        // Panel overflow can move its dots to the end of the child list while
        // laying them out farther in. Use the physical positions of visible items.
        let button = null;
        let nearest = Infinity;
        for (const container of group.get_children()) {
            const child = container.get_first_child();
            if (!(child instanceof PanelMenu.ButtonBox) || !container.visible || !container.opacity ||
                !child.visible || !child.get_n_children())
                continue;
            const allocation = container.allocation;
            const edge = left ? allocation.x1 : -allocation.x2;
            if (Number.isFinite(edge) && edge < nearest && allocation.get_width() > 0) {
                nearest = edge;
                button = child;
            }
        }
        return button;
    }

    _sync() {
        for (const actor of this._watched)
            actor.disconnectObject(this._watchOwner);
        this._watched.clear();
        this._watchOwner ??= {};
        for (const group of this._groups) {
            for (const container of group.get_children()) {
                for (const actor of [container, container.get_first_child()].filter(Boolean)) {
                    this._watched.add(actor);
                    actor.connectObject('notify::visible', () => this._queueSync(),
                        'notify::opacity', () => this._queueSync(),
                        'destroy', () => this._watched.delete(actor), this._watchOwner);
                }
            }
        }
        const buttons = this._groups.map((group, side) => this._button(group, this._isLeft(side)));
        for (const [side, button] of buttons.entries()) {
            if (button !== this._edges[side]?.button)
                this._removeEdge(side);
        }
        for (const [side, button] of buttons.entries()) {
            if (!button || this._edges[side])
                continue;
            const actor = stable(new St.Widget({
                name: 'andromeda-panel-edge-hit-area',
                reactive: button.reactive,
            }));
            const edge = {button, actor, owner: {}, release: holdStable(button)};
            this._edges[side] = edge;
            button.add_child(actor);
            button.connectObject('notify::reactive', () => { actor.reactive = button.reactive; },
                'destroy', () => {
                    // The parent destroys the hit area. Never touch it afterwards.
                    this._edges[side] = null;
                    this._queueSync();
                }, edge.owner);
        }
        Main.panel.queue_relayout();
    }

    _allocate(width, height) {
        for (let side = 0; side < 2; side++) {
            const left = this._isLeft(side);
            const edge = this._edges[side];
            if (this._button(this._groups[side], left) !== (edge?.button ?? null)) {
                if (edge) {
                    edge.pickBox = null;
                    edge.actor.allocate(new Clutter.ActorBox());
                }
                this._queueSync();
                continue;
            }
            if (!edge)
                continue;
            // Read the just-assigned boxes, never force another allocation.
            let x = 0, y = 0;
            let parent = edge.button;
            while (parent && parent !== Main.panel) {
                x += parent.allocation.x1;
                y += parent.allocation.y1;
                parent = parent.get_parent();
            }
            const box = new Clutter.ActorBox();
            const x1 = left ? -x : edge.button.allocation.get_width();
            const x2 = left ? 0 : width - x;
            edge.pickBox = null;
            if (parent && Number.isFinite(x1) && Number.isFinite(x2) && Number.isFinite(y) && x2 > x1) {
                box.x1 = x1;
                box.x2 = x2;
                box.y1 = -y;
                box.y2 = height - y;
                if (this._pickEffect.enabled)
                    edge.pickBox = new Clutter.ActorBox({x1: x + x1, x2: x + x2, y1: 0, y2: height});
            }
            edge.actor.allocate(box);
        }
    }

    _pick(context) {
        const {panel} = Main;
        // Log the mirrored gap from the panel so culling a button's subtree
        // can't drop the hit. The picked actor still belongs to the button.
        for (const edge of this._edges) {
            if (!edge?.pickBox || !edge.actor.mapped || !edge.actor.should_pick(context))
                continue;
            const box = edge.pickBox.copy();
            for (let parent = edge.button; parent !== panel; parent = parent.get_parent()) {
                box.x1 += parent.translation_x;
                box.x2 += parent.translation_x;
                box.y1 += parent.translation_y;
                box.y2 += parent.translation_y;
            }
            edge.actor.pick_box(context, box);
        }
    }

    _navigateRTL(source) {
        const key = source._keyController.get_key()[1];
        if ((key !== Clutter.KEY_Left && key !== Clutter.KEY_Right) || !source.has_allocation())
            return false;

        // Overflow may lay out a button beyond its panel group's allocation.
        // Use the actual button positions so Left and Right stay physical.
        const [origin] = source.get_transformed_position();
        const direction = key === Clutter.KEY_Left ? -1 : 1;
        let nearest = Infinity, target = null;
        for (const group of [Main.panel._leftBox, Main.panel._centerBox, Main.panel._rightBox]) {
            for (const container of group.get_children()) {
                const button = container.get_first_child();
                if (!(button instanceof PanelMenu.Button) || !button.mapped || !button.reactive ||
                    !button.can_focus || !button.has_allocation() || !button.allocation.get_width())
                    continue;
                const [x] = button.get_transformed_position();
                const distance = (x - origin) * direction;
                if (distance > 0 && distance < nearest) {
                    nearest = distance;
                    target = button;
                }
            }
        }
        target?.grab_key_focus();
        return true;
    }

    _removeEdge(side) {
        const edge = this._edges[side];
        if (!edge)
            return;
        edge.button.disconnectObject(edge.owner);
        edge.actor.destroy();
        edge.release();
        this._edges[side] = null;
    }

    disable() {
        this._enabled = false;
        if (this._syncId) {
            GLib.source_remove(this._syncId);
            this._syncId = 0;
        }
        Main.sessionMode.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        this._settings.disconnectObject(this);
        this._theme.disconnectObject(this);
        Main.panel.disconnectObject(this);
        Main.panel.remove_style_class_name('andromeda-compact');
        Main.panel.remove_effect(this._pickEffect);
        this._pickEffect = null;
        for (const group of this._groups)
            group.disconnectObject(this);
        for (const actor of this._watched)
            actor.disconnectObject(this._watchOwner);
        this._watched.clear();
        this._removeEdge(0);
        this._removeEdge(1);
        this._injections.clear();
        this._injections = null;
        Main.panel.queue_relayout();
    }
}
