import Cairo from 'cairo';
import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {appWindowRadius} from './appWindowShape.js';
import {BAR_FILL_EFFECT_NAME} from './barFill.js';
import {animationsEnabled} from './splitDivider.js';
import {matches} from './windowResize.js';

export function filletCorners(frame, area, topBar, bottomBar) {
    const top = topBar && frame.y === area.y;
    const bottom = bottomBar && frame.y + frame.height === area.y + area.height;
    const left = frame.x === area.x;
    const right = frame.x + frame.width === area.x + area.width;
    const corners = new Map();
    if (top && left)
        corners.set('top-left', topBar);
    if (top && right)
        corners.set('top-right', topBar);
    if (bottom && left)
        corners.set('bottom-left', bottomBar);
    if (bottom && right)
        corners.set('bottom-right', bottomBar);
    return corners;
}

export const WindowFillets = GObject.registerClass(
class WindowFillets extends Clutter.Actor {
    _init(queueSync, settings) {
        super._init({reactive: false, layout_manager: new Clutter.FixedLayout()});
        this._corners = new Map();
        this._queueSync = queueSync;
        this._radius = appWindowRadius(settings);
        // Set before parenting so the layer can never enter a sprite's pick.
        Shell.util_set_hidden_from_pick(this, true);
    }

    place(frame, scale, corners, {immediate = false} = {}) {
        const radius = Math.round(this._radius * scale) + 2 * Math.round(scale);
        const overlap = Math.round(scale);
        const changed = !this._frame || !matches(frame, this._frame, 0) || this._scale !== scale;
        if (changed) {
            this._frame = frame;
            this._scale = scale;
            this.set_position(Math.round(frame.x), Math.round(frame.y) - overlap);
            this.set_size(Math.round(frame.width), Math.round(frame.height) + 2 * overlap);
        }
        for (const [corner, entry] of this._corners) {
            if (entry.bar !== corners.get(corner)) {
                this._corners.delete(corner);
                entry.actor.destroy();
            }
        }
        for (const [corner, bar] of corners) {
            const entry = this._corners.get(corner);
            if (entry && !changed)
                continue;
            const right = corner.endsWith('right');
            const bottom = corner.startsWith('bottom');
            const actor = entry?.actor ?? this._addCorner(corner, bar, right, bottom, immediate ? 255 : 0);
            actor.set_position(right ? Math.round(frame.width) - radius : 0,
                bottom ? Math.round(frame.height) - radius + overlap : 0);
            actor.set_size(radius, radius + overlap);
            if (!entry && !immediate)
                actor.ease({opacity: 255, duration: animationsEnabled() ? 300 : 0,
                    mode: Clutter.AnimationMode.EASE_OUT_CUBIC});
        }
    }

    _addCorner(corner, bar, right, bottom, opacity) {
        const actor = new St.DrawingArea({name: `andromeda-bar-fillet-${corner}`, reactive: false, opacity});
        const entry = {actor, bar};
        this._corners.set(corner, entry);
        Shell.util_set_hidden_from_pick(actor, true);
        let fill = null;
        const syncFill = () => {
            const next = bar.get_effect(BAR_FILL_EFFECT_NAME);
            if (fill === next)
                return;
            fill?.disconnectObject(actor);
            fill = next;
            fill?.connectObject('notify::alpha', () => actor.queue_repaint(), actor);
            actor.queue_repaint();
        };
        actor.connect('repaint', () => {
            const cr = actor.get_context();
            if (entry.bar) {
                const [width, height] = actor.get_surface_size();
                const {red, green, blue, alpha} = entry.bar.get_theme_node().get_background_color();
                // The top bar draws its black fill behind the CSS background.
                if (alpha < 255 && fill && fill.alpha > 0) {
                    cr.setSourceRGBA(0, 0, 0, fill.alpha);
                    cr.paint();
                }
                cr.setSourceRGBA(red / 255, green / 255, blue / 255, alpha / 255);
                cr.paint();
                cr.setOperator(Cairo.Operator.CLEAR);
                // The center is one radius inside the frame, leaving the overlap strip intact.
                cr.arc(right ? 0 : width, bottom ? 0 : height, width, 0, 2 * Math.PI);
                cr.fill();
            }
            cr.$dispose();
        });
        bar.connectObject('style-changed', () => actor.queue_repaint(), 'notify::effect', syncFill, 'destroy', () => {
            fill?.disconnectObject(actor);
            fill = null;
            entry.bar = null;
            actor.queue_repaint();
            this._queueSync();
        }, actor);
        actor.connect('destroy', () => {
            fill?.disconnectObject(actor);
            entry.bar?.disconnectObject(actor);
            actor.remove_all_transitions();
        });
        this.add_child(actor);
        syncFill();
        return actor;
    }
});
