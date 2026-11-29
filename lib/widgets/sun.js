import GObject from 'gi://GObject';
import GLib from 'gi://GLib';

import {text} from './clock.js';
import {meterInk} from './systemDrawing.js';
import {skyLines, SkyWidget} from './skySource.js';
import {nextSunWake, sunEvents, sunProgress} from './skyModel.js';

const polarText = sun => sun.polar === 'day' ? 'Sun up all day' : sun.polar === 'night' ? 'Sun down all day' : '';
const daylight = length => {
    if (length === null) return '—';
    const minutes = Math.round(length / 60000);
    return `${Math.floor(minutes / 60)} h ${minutes % 60} min of daylight`;
};
export function daylightChange(today, tomorrow) {
    if (today === null || tomorrow === null) return '';
    const difference = Math.round((tomorrow - today) / 60000);
    return difference ? `${Math.abs(difference)} min ${difference > 0 ? 'longer' : 'shorter'} tomorrow` : 'Same daylight tomorrow';
}

export const SunWidget = GObject.registerClass(
class SunWidget extends SkyWidget {
    _init(context = {}) {
        super._init(context, 'Sunrise and sunset');
    }

    _sample() {
        this._data = {rise: '6:12 AM', set: '7:53 PM', length: '13 h 41 min of daylight',
            change: '2 min shorter tomorrow', progress: 0.4, polar: ''};
        this._accessible();
    }

    _update(now, day) {
        const {latitude, longitude, timezone} = this._location;
        const events = date => sunEvents(date.get_year(), date.get_month(), date.get_day_of_month(), latitude, longitude,
            GLib.DateTime.new(timezone, date.get_year(), date.get_month(), date.get_day_of_month(), 12, 0, 0).to_unix() * 1000);
        const sun = events(day.local), tomorrow = events(day.local.add_days(1));
        const format = time => time === null ? '—' : GLib.DateTime.new_from_unix_utc(Math.round(time / 60000) * 60)
            .to_timezone(timezone).format(this._source.format());
        this._data = {rise: format(sun.sunrise), set: format(sun.sunset), length: daylight(sun.dayLength),
            change: daylightChange(sun.dayLength, tomorrow.dayLength), progress: sunProgress(now, sun), polar: polarText(sun)};
        this._accessible();
        return nextSunWake(now, sun, day.midnight);
    }

    _accessible() {
        const d = this._data;
        this.accessible_name = `Sunrise and sunset, ${d.polar || `sunrise ${d.rise}, sunset ${d.set}`}, ${d.length}, ${d.change}`;
    }

    _draw(cr, w, h, s) {
        const d = this._data;
        const times = d.polar || `↑ ${d.rise}   ↓ ${d.set}`;
        const candidates = [{value: times, size: 12}, {value: d.length, size: 12},
            ...(this._spans.w >= 4 ? [{value: d.change, size: 12}] : [])];
        const compact = this._spans.h === 1;
        const {lines, drawing, lineHeight, top} = skyLines(this, compact ? candidates.slice(0, 1) : candidates, w, h, s);
        const rx = Math.max(1, Math.min(w / 2 - 6 * s, drawing / 2));
        const ry = Math.max(1, drawing * 0.65), cx = w / 2, baseline = top + drawing - 12 * s;
        const left = cx - rx, right = cx + rx;
        cr.save(); cr.translate(cx, baseline); cr.scale(rx, ry);
        cr.arc(0, 0, 1, Math.PI, 2 * Math.PI); cr.restore();
        meterInk(cr, this, 'onSurface', 0.2); cr.setLineWidth(1.5 * s); cr.stroke();
        cr.moveTo(left, baseline); cr.lineTo(right, baseline); cr.stroke();
        const angle = Math.PI * (1 - (d.progress ?? 1));
        meterInk(cr, this, 'primary', d.progress === null ? 0.35 : 1);
        cr.arc(d.progress === null ? right : cx + rx * Math.cos(angle),
            d.progress === null ? baseline + 8 * s : baseline - ry * Math.sin(angle), 5 * s, 0, 2 * Math.PI); cr.fill();
        lines.forEach((line, i) => text(cr, this, line.value, cx,
            top + drawing + (i + 0.5) * lineHeight, line.size * s));
    }
});
