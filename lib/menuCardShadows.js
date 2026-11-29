import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import St from 'gi://St';

import {addSoftShadow, POPUP_SHADOW, removeSoftShadow} from './softShadow.js';

export const MENU_CARD_RADIUS = 24;
export const MENU_CARD_SHADOW = POPUP_SHADOW;

// Shadow-only siblings must precede every fill, including neighboring cards.
// Their effects extend the host's paint volume through BoxPointer's opacity
// redirect; keep any content bounds/masks on the separate rows child.
export class MenuCardShadows {
    constructor(host, count) {
        this.actors = [];
        this._radii = [];
        this._host = host;
        this._destroyId = host.connect('destroy', () => this.destroy());
        this.resize(count);
    }

    resize(count) {
        while (this.actors.length > count) {
            const actor = this.actors.at(-1);
            removeSoftShadow(actor);
            actor.destroy();
            this.actors.pop();
            this._radii.pop();
        }
        while (this.actors.length < count) {
            const i = this.actors.length;
            const actor = new St.Widget({opacity: 0, reactive: false, can_focus: false});
            actor.add_accessible_state(Atk.StateType.HORIZONTAL);
            this._host.insert_child_at_index(actor, i);
            addSoftShadow(actor, {radius: MENU_CARD_RADIUS, layers: MENU_CARD_SHADOW});
            actor.connect('destroy', () => { this.actors[i] = null; });
            this.actors.push(actor);
            this._radii.push(MENU_CARD_RADIUS);
        }
    }

    // Called only by the host's allocator, after its content has been allocated.
    // Rectangles use host coordinates; radii, like softShadow's layers, use dp.
    // Visibility never changes here (that would queue a relayout mid-allocation):
    // a missing card gets an empty box and no opacity.
    allocate(cards) {
        for (const [i, actor] of this.actors.entries()) {
            const {rect, radius = MENU_CARD_RADIUS} = cards[i] ?? {};
            const shown = !!rect && rect.x2 > rect.x1 && rect.y2 > rect.y1;
            if (actor.opacity !== (shown ? 255 : 0))
                actor.opacity = shown ? 255 : 0;
            if (!shown) {
                actor.allocate(new Clutter.ActorBox());
                continue;
            }
            if (radius !== this._radii[i]) {
                removeSoftShadow(actor);
                addSoftShadow(actor, {radius, layers: MENU_CARD_SHADOW});
                this._radii[i] = radius;
            }
            actor.allocate(rect);
        }
    }

    destroy() {
        if (!this._host)
            return;
        this._host.disconnect(this._destroyId);
        this._host = null;
        for (const actor of this.actors) {
            if (!actor)
                continue;
            removeSoftShadow(actor);
            actor.destroy();
        }
        this.actors = [];
        this._radii = [];
    }
}
