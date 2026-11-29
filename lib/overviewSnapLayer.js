import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {easeActor, STANDARD_DECELERATE} from './motion.js';

export const SNAP_OUTLINE_TIME = 150;

export const SnapZoneLayer = GObject.registerClass(
class SnapZoneLayer extends St.Widget {
    _init(areas, acceptDrop) {
        // Keep the parent out of the pick at points between the clear strips.
        super._init({width: 0, height: 0, layout_manager: new Clutter.FixedLayout()});
        this.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._delegate = {acceptDrop};
        for (const zones of areas.values()) {
            for (const rect of Object.values(zones))
                this.add_child(new Clutter.Actor({...rect, reactive: true}));
        }
        this._outline = new St.Widget({style_class: 'tile-preview', opacity: 0});
        this._outlined = false;
        Shell.util_set_hidden_from_pick(this._outline, true);
        this.add_child(this._outline);
    }

    showOutline(rect) {
        const outline = this._outline;
        if (rect) {
            outline.set_position(Math.round(rect.x), Math.round(rect.y));
            outline.set_size(Math.round(rect.width), Math.round(rect.height));
        }
        if (!!rect !== this._outlined)
            easeActor(outline, {opacity: rect ? 255 : 0, duration: SNAP_OUTLINE_TIME}, STANDARD_DECELERATE);
        this._outlined = !!rect;
    }

    takeOutline() {
        const outline = this._outline;
        outline.remove_transition('opacity');
        outline.opacity = 255;
        this.remove_child(outline);
        this._outline = null;
        return outline;
    }
});
