import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import St from 'gi://St';

import {easeActor, EMPHASIZED_DECELERATE} from './motion.js';
import {addSoftShadow} from './softShadow.js';

const PREFIX = 'andromeda-layout-picker';
const PARTS = [['left', 'right'], ['top', 'bottom'],
    ['top-left', 'top-right', 'bottom-left', 'bottom-right'], ['full']];
const accessible = actor => {
    actor.add_accessible_state(Atk.StateType.HORIZONTAL);
    return actor;
};

export function pickerGeometry(monitor, scale = 1, topInset = 0) {
    const width = 386 * scale, height = 80 * scale;
    return {x: Math.round(monitor.x + (monitor.width - width) / 2), y: monitor.y,
        width, height, shownY: monitor.y + topInset + 8 * scale, peek: 10 * scale - height};
}

export function pickerState(monitor, fullscreen, rect, x, y) {
    if (!monitor || monitor.inFullscreen || fullscreen ||
        x < monitor.x || x >= monitor.x + monitor.width ||
        y < monitor.y || y >= monitor.y + monitor.height)
        return 'hidden';
    // From the monitor's top edge, where a drag pushes the pointer, down to the sheet's bottom.
    return x >= rect.x && x < rect.x + rect.width &&
        y < rect.shownY + rect.height ? 'shown' : 'peek';
}

// Boxes are target allocations relative to the sheet, never queried through a relayout.
export function pickerPart(box, target, x, y) {
    if (x < box.x1 || x >= box.x2 || y < box.y1 || y >= box.y2)
        return null;
    const right = x >= (box.x1 + box.x2) / 2;
    const bottom = y >= (box.y1 + box.y2) / 2;
    if (target === 0)
        return right ? 'right' : 'left';
    if (target === 1)
        return bottom ? 'bottom' : 'top';
    if (target === 2)
        return `${bottom ? 'bottom' : 'top'}-${right ? 'right' : 'left'}`;
    return 'full';
}

export const LayoutPicker = GObject.registerClass(
class LayoutPicker extends St.BoxLayout {
    _init(scale) {
        super._init({style_class: PREFIX, visible: false,
            orientation: Clutter.Orientation.HORIZONTAL});
        accessible(this);
        this.state = 'hidden';
        this.geometry = null;
        this._targets = PARTS.map(parts => {
            const target = accessible(new St.Widget({style_class: `${PREFIX}-target`,
                width: 84 * scale, height: 60 * scale, layout_manager: new Clutter.BinLayout()}));
            const glyph = accessible(new St.Widget({width: 54 * scale, height: 36 * scale,
                x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER}));
            target.add_child(glyph);
            const panes = parts.map(side => {
                const horizontal = side === 'left' || side === 'right' || side.includes('-');
                const vertical = side === 'top' || side === 'bottom' || side.includes('-');
                const pane = accessible(new St.Widget({style_class: `${PREFIX}-pane`,
                    x: (side.endsWith('right') ? 29 : 0) * scale,
                    y: (side.startsWith('bottom') ? 20 : 0) * scale,
                    width: (horizontal ? 25 : 54) * scale, height: (vertical ? 16 : 36) * scale}));
                glyph.add_child(pane);
                return {side, pane};
            });
            this.add_child(target);
            return {target, panes};
        });
        addSoftShadow(this, {radius: 40});
    }

    place(geometry) {
        this.geometry = geometry;
        this.set_position(geometry.x, geometry.y);
        this.set_size(geometry.width, geometry.height);
    }

    setState(state, onSettled = null, immediate = false) {
        if (this.state === state && !immediate)
            return;
        const entering = state === 'shown' || state === 'peek' && this.state === 'hidden';
        this.state = state;
        this.remove_all_transitions();
        if (state !== 'shown')
            this.select(null);
        const {height, peek, shownY, y} = this.geometry;
        const translation = state === 'hidden' ? -height : state === 'peek' ? peek : shownY - y;
        const opacity = state === 'hidden' ? 0 : 255;
        const settings = St.Settings.get();
        const complete = () => {
            this.visible = this.state !== 'hidden';
            onSettled?.();
        };
        if (immediate || !settings.enable_animations || settings.reducedMotion === St.ReducedMotion.REDUCE) {
            this.translation_y = translation;
            this.opacity = opacity;
            complete();
            return;
        }
        if (!this.visible && state !== 'hidden') {
            this.translation_y = -height;
            this.opacity = 0;
            this.visible = true;
        }
        easeActor(this, {translation_y: translation, opacity,
            duration: entering ? 250 : 200,
            onComplete: complete}, EMPHASIZED_DECELERATE);
    }

    hit(x, y) {
        if (this.state !== 'shown')
            return null;
        const localX = x - this.geometry.x, localY = y - this.geometry.shownY;
        for (const [index, {target}] of this._targets.entries()) {
            const side = pickerPart(target.allocation, index, localX, localY);
            if (side)
                return side;
        }
        return null;
    }

    select(side) {
        if (this._selected === side)
            return;
        this._selected = side;
        for (const {target, panes} of this._targets) {
            const hovered = panes.some(part => part.side === side);
            if (hovered)
                target.add_style_class_name(`${PREFIX}-hover`);
            else
                target.remove_style_class_name(`${PREFIX}-hover`);
            for (const part of panes) {
                if (part.side === side)
                    part.pane.add_style_class_name(`${PREFIX}-selected`);
                else
                    part.pane.remove_style_class_name(`${PREFIX}-selected`);
            }
        }
    }
});
