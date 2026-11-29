import Cairo from 'cairo';
import Clutter from 'gi://Clutter';
import St from 'gi://St';

import {rounded} from './clock.js';

export const systemStyle = 'andromeda-widget';
export const widgetScale = () => St.ThemeContext.get_for_stage(global.stage).scale_factor;

export function meterInk(cr, actor, role, alpha = 1) {
    const node = actor.get_theme_node();
    const [found, value] = node.lookup_color(`-widget-${role}`, true);
    const color = found ? value : node.get_foreground_color();
    cr.setSourceRGBA(color.red / 255, color.green / 255, color.blue / 255, color.alpha / 255 * alpha);
}

export function paintMeter(area, draw) {
    const cr = area.get_context();
    try {
        const [w, h] = area.get_surface_size();
        if (w > 0 && h > 0)
            draw(cr, w, h);
    } finally { cr.$dispose(); }
}

export function allocateMeter(actor, x, y, w, h) {
    actor.allocate(new Clutter.ActorBox({x1: Math.round(x), y1: Math.round(y),
        x2: Math.round(x + Math.max(0, w)), y2: Math.round(y + Math.max(0, h))}));
}

export function meterRing(cr, actor, x, y, radius, stroke, fraction, error = false, roundCaps = false) {
    cr.save();
    if (roundCaps) cr.setLineCap(Cairo.LineCap.ROUND);
    cr.newPath();
    cr.setLineWidth(stroke);
    meterInk(cr, actor, 'onSurface', 0.12);
    cr.arc(x, y, radius, 0, 2 * Math.PI);
    cr.stroke();
    if (fraction !== null && fraction > 0) {
        meterInk(cr, actor, error ? 'error' : 'primary');
        cr.newPath();
        cr.arc(x, y, radius, -Math.PI / 2, -Math.PI / 2 + 2 * Math.PI * fraction);
        cr.stroke();
    }
    cr.restore();
}

export function meterBar(cr, actor, x, y, w, h, fraction, error = false) {
    cr.save();
    cr.newPath();
    cr.translate(x, y);
    rounded(cr, w, h, h / 2);
    meterInk(cr, actor, 'onSurface', 0.12);
    cr.fill();
    if (fraction !== null && fraction > 0) {
        cr.newPath();
        rounded(cr, w * fraction, h, Math.min(h / 2, w * fraction / 2));
        meterInk(cr, actor, error ? 'error' : 'primary');
        cr.fill();
    }
    cr.restore();
}
