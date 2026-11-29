import GObject from 'gi://GObject';
import GLib from 'gi://GLib';

import {text} from './clock.js';
import {meterInk} from './systemDrawing.js';
import {skyLines, SkyWidget} from './skySource.js';
import {moonShape, moonState, nextMoonWake} from './skyModel.js';

export function drawMoon(cr, actor, x, y, radius, phase, latitude) {
    const {side, terminator} = moonShape(phase, latitude);
    cr.save(); cr.translate(x, y); cr.scale(side * radius, radius);
    meterInk(cr, actor, 'onSurfaceVariant', 0.2);
    cr.arc(0, 0, 1, 0, Math.PI * 2); cr.fill();
    meterInk(cr, actor, 'onSurface');
    cr.newPath();
    cr.arc(0, 0, 1, -Math.PI / 2, Math.PI / 2);
    // Parametric half-ellipse avoids negative/zero Cairo scale at quarters.
    for (let i = 0; i <= 64; i++) {
        const a = Math.PI / 2 - i * Math.PI / 64;
        cr.lineTo(terminator * Math.cos(a), Math.sin(a));
    }
    cr.closePath(); cr.fill(); cr.restore();
}

export const MoonWidget = GObject.registerClass(
class MoonWidget extends SkyWidget {
    _init(context = {}) {
        super._init(context, 'Moon phase');
    }

    _sample() {
        this._data = {phase: Math.acos(1 - 2 * 0.78) / (Math.PI * 2), illumination: 0.78,
            name: 'Waxing gibbous', next: 'Full moon Fri, Nov 20', latitude: 40};
        this._accessible();
    }

    _update(now, day) {
        const moon = moonState(now);
        const date = GLib.DateTime.new_from_unix_utc(Math.floor(moon.upcoming.time / 1000))
            .to_timezone(this._location.timezone).format('%a, %b %-d');
        this._data = {...moon, next: `${moon.upcoming.name} ${date}`, latitude: this._location.latitude};
        this._accessible();
        return nextMoonWake(now, moon, day.midnight);
    }

    _accessible() {
        const d = this._data;
        this.accessible_name = `Moon phase, ${d.name}, ${Math.round(d.illumination * 100)} percent illuminated, ${d.next}`;
    }

    _draw(cr, w, h, s) {
        const d = this._data, compact = this._spans.w === 1 && this._spans.h === 1;
        const candidates = compact ? [] : [{value: d.name, size: 14},
            {value: `${Math.round(d.illumination * 100)}% illuminated`, size: 12}, {value: d.next, size: 12}];
        const {lines, drawing, lineHeight, top} = skyLines(this, candidates, w, h, s);
        drawMoon(cr, this, w / 2, top + drawing / 2, Math.max(1, drawing / 2), d.phase, d.latitude);
        lines.forEach((line, i) => text(cr, this, line.value, w / 2,
            top + drawing + (i + 0.5) * lineHeight, line.size * s));
    }
});
