import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import St from 'gi://St';

import {settleChildStyles} from './childStyles.js';
import {easeActor, EMPHASIZED_DECELERATE} from './motion.js';
import {addSoftShadow, removeSoftShadow} from './softShadow.js';

const PREFIX = 'andromeda-layout-picker';
const SHADOW_RADIUS = 40;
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

export function pickerShadowAtlases(scale, resourceScales) {
    // The default popup shadow has a blur of 50 logical px, twice its sigma.
    return resourceScales.map(resourceScale => [
        Math.max(25 * scale, 0.5 / resourceScale), SHADOW_RADIUS * scale, resourceScale]);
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
                layout_manager: new Clutter.BinLayout()}));
            const glyph = accessible(new St.Widget({
                x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER}));
            target.add_child(glyph);
            const panes = parts.map(side => {
                const pane = accessible(new St.Widget({style_class: `${PREFIX}-pane`}));
                glyph.add_child(pane);
                return {side, pane};
            });
            this.add_child(target);
            return {target, glyph, panes};
        });
        this._allocatedScale = 0;
        this.setScale(scale);
        this.syncShadow();

        settleChildStyles(this);
    }

    vfunc_allocate(box) {
        super.vfunc_allocate(box);
        if (this.boxesStale) {
            this._allocatedScale = this._scale;
            this.onBoxesReady?.();
        }
    }

    setScale(scale) {
        this._scale = scale;
        for (const {target, glyph, panes} of this._targets) {
            target.set_size(84 * scale, 60 * scale);
            glyph.set_size(54 * scale, 36 * scale);
            for (const {side, pane} of panes) {
                const horizontal = side === 'left' || side === 'right' || side.includes('-');
                const vertical = side === 'top' || side === 'bottom' || side.includes('-');
                pane.set_position((side.endsWith('right') ? 29 : 0) * scale,
                    (side.startsWith('bottom') ? 20 : 0) * scale);
                pane.set_size((horizontal ? 25 : 54) * scale, (vertical ? 16 : 36) * scale);
            }
        }
    }

    get boxesStale() {
        return this._allocatedScale !== this._scale;
    }

    syncShadow() {
        if (St.Settings.get().high_contrast)
            removeSoftShadow(this);
        else
            addSoftShadow(this, {radius: SHADOW_RADIUS});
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
        if (this.state !== 'shown' || this.boxesStale)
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
