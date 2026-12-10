import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GObject from 'gi://GObject';

export const BAR_FILL_EFFECT_NAME = 'andromeda-bar-fill';

export const BarFill = GObject.registerClass({
    Properties: {
        alpha: GObject.ParamSpec.double('alpha', null, null,
            GObject.ParamFlags.READWRITE | GObject.ParamFlags.EXPLICIT_NOTIFY, 0, 1, 0),
    },
},
class BarFill extends Clutter.Effect {
    constructor() {
        super();
        this._alpha = 0;
        this.enabled = false;
    }

    get alpha() {
        return this._alpha;
    }

    set alpha(alpha) {
        if (alpha === this._alpha)
            return;
        this._alpha = alpha;
        const enabled = alpha > 0;
        // Repaint even while unmapped: a clone (the fullscreen slide) can still show the bar.
        if (this.enabled !== enabled)
            this.enabled = enabled;
        else
            this.queue_repaint();
        this.notify('alpha');
    }

    vfunc_paint_node(node, _paintContext, _flags) {
        const actor = this.get_actor();
        const alpha = this._alpha * actor.get_paint_opacity() / 255;
        if (alpha > 0) {
            const [width, height] = actor.get_size();
            const color = new Cogl.Color();
            color.init_from_4f(0, 0, 0, alpha);
            const fill = Clutter.ColorNode.new(color);
            fill.add_rectangle(new Clutter.ActorBox({x1: 0, y1: 0, x2: width, y2: height}));
            node.add_child(fill);
        }
        node.add_child(new Clutter.ActorNode(actor, -1));
    }
});
