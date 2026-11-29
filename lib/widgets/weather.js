import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import GWeather from 'gi://GWeather';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {weatherGicon} from '../weather.js';
import {ink, rounded, text, timeFormat, watchClock} from './clock.js';
import {widgetContentBox, widgetContentScale} from './resizeLayout.js';

// Share Shell's instance: WeatherClient has no destroy API.
export function weatherClient() {
    return Main.panel.statusArea.dateMenu?._weatherItem?._weatherClient ?? null;
}

export function weatherAvailable() {
    const client = weatherClient();
    return !!client?.available && client.hasLocation;
}

const temperature = info => {
    const [ok, value] = info.get_value_temp(GWeather.TemperatureUnit.DEFAULT);
    return ok && Number.isFinite(value) ? value : null;
};
const degrees = value => value === null ? '–' : `${Math.round(value)}°`;

// Use GWeather's preference and native locale resolution, as live DEFAULT readings do.
export function sampleWeather(now = GLib.DateTime.new_now_local()) {
    const settings = new Gio.Settings({schema_id: 'org.gnome.GWeather4'});
    const unit = GWeather.TemperatureUnit.to_real(settings.get_enum('temperature-unit'));
    const value = c => unit === GWeather.TemperatureUnit.FAHRENHEIT ? c * 9 / 5 + 32
        : unit === GWeather.TemperatureUnit.KELVIN ? c + 273.15 : c;
    const info = name => ({get_icon_name: () => name, get_symbolic_icon_name: () => `${name}-symbolic`});
    const partly = 'weather-few-clouds', clear = 'weather-clear';
    return {sample: true, info: info(partly), location: 'Your city', temperature: degrees(value(21)),
        condition: 'Partly cloudy', high: degrees(value(24)), low: degrees(value(15)), attribution: '',
        hourly: [[21, partly], [22, clear], [22, clear], [20, 'weather-overcast']].map(([c, name], i) => {
            const date = now.add_hours(i);
            return {info: info(name), date, timestamp: date.to_unix(), value: value(c)};
        }),
        daily: [[24, 15, partly], [23, 14, 'weather-showers'], [25, 16, clear]].map(([high, low, name], i) =>
            ({info: info(name), date: now.add_days(i), high: value(high), low: value(low)}))};
}

export function previewWeather(client, preview, now = GLib.DateTime.new_now_local()) {
    const data = client?.available && client.hasLocation ? weatherData(client.info, now) : null;
    return data ? {...data, attribution: preview ? '' : data.attribution} : preview ? sampleWeather(now) : null;
}

export function weatherCondition(info) {
    const unknown = GLib.dpgettext2('libgweather-4.0', 'sky conditions', 'Unknown').toLocaleLowerCase();
    const summary = value => {
        const label = value?.trim() ?? '';
        return ['', '-', '–', 'unknown', unknown].includes(label.toLocaleLowerCase()) ? '' : label;
    };
    return summary(info.get_conditions()) || summary(info.get_sky());
}

export function weatherData(info, now = GLib.DateTime.new_now_local()) {
    if (!info?.is_valid())
        return null;
    const location = info.get_location();
    const zone = location?.get_timezone_str?.();
    const timezone = (zone ? GLib.TimeZone.new_identifier(zone) : null) ?? GLib.TimeZone.new_local();
    now = now.to_timezone(timezone);
    const forecasts = (info.get_forecast_list() ?? []).flatMap(entry => {
        if (!entry.is_valid())
            return [];
        const [valid, timestamp] = entry.get_value_update();
        const value = temperature(entry);
        const date = valid && timestamp > 0 ? GLib.DateTime.new_from_unix_utc(timestamp).to_timezone(timezone) : null;
        return date && value !== null ? [{info: entry, timestamp, date, value}] : [];
    }).sort((a, b) => a.timestamp - b.timestamp);
    const today = now.format('%F');
    const current = temperature(info);
    const todayValues = forecasts.filter(entry => entry.date.format('%F') === today).map(entry => entry.value);
    if (current !== null && todayValues.length)
        todayValues.push(current);
    const range = (method, fallback) => {
        const [ok, value] = info[method](GWeather.TemperatureUnit.DEFAULT);
        return ok && Number.isFinite(value) ? value : todayValues.length ? fallback(...todayValues) : null;
    };
    const hourly = [];
    for (const entry of forecasts) {
        if (entry.timestamp >= now.to_unix() && (!hourly.length || entry.timestamp - hourly.at(-1).timestamp >= 3600))
            hourly.push(entry);
        if (hourly.length === 4)
            break;
    }
    const days = new Map();
    for (const entry of forecasts) {
        const key = entry.date.format('%F');
        if (key <= today)
            continue;
        const day = days.get(key) ?? {...entry, high: entry.value, low: entry.value};
        if (Math.abs(entry.date.get_hour() - 12) < Math.abs(day.date.get_hour() - 12))
            Object.assign(day, entry);
        day.high = Math.max(day.high, entry.value);
        day.low = Math.min(day.low, entry.value);
        days.set(key, day);
    }
    let attribution = '';
    try {
        const markup = info.get_attribution?.();
        if (markup) {
            const [, , value] = Pango.parse_markup(markup.replace(/<[^>]*>/g, ''), -1, '\0');
            attribution = value.replace(/\s+/g, ' ').trim();
        }
    } catch { /* GWeather attribution may contain HTML entities outside Pango markup. */ }
    return {info, temperature: degrees(current),
        location: location?.get_city_name() || location?.get_name() || 'Weather',
        condition: weatherCondition(info),
        high: degrees(range('get_value_temp_max', Math.max)), low: degrees(range('get_value_temp_min', Math.min)),
        attribution, hourly, daily: [...days.values()].slice(0, 3)};
}

const WeatherIcon = GObject.registerClass(
class WeatherIcon extends St.Widget {
    _init(size) {
        super._init();
        this.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._size = size;
        this._icon = new St.Icon({icon_size: size});
        this._icon.add_accessible_state(Atk.StateType.HORIZONTAL);
        this.add_child(this._icon);
    }

    set gicon(value) {
        this._icon.gicon = value;
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const size = this._size * St.ThemeContext.get_for_stage(global.stage).scale_factor;
        this._icon.allocate(new Clutter.ActorBox({x1: 0, y1: 0, x2: size, y2: size}));
        // St.Icon centers its natural-size texture; allocation alone won't enlarge it.
        this._icon.set_scale(box.get_width() / size, box.get_height() / size);
    }
});

export const WeatherWidget = GObject.registerClass(
class WeatherWidget extends St.Widget {
    _init(context = {}) {
        super._init({style_class: 'andromeda-widget andromeda-widget-weather',
            x_expand: true, y_expand: true, clip_to_allocation: true});
        this.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._alive = true;
        this._freeform = context.kind === 'weather-freeform';
        this._spans = context.noteItem;
        this._preview = !!context.preview;
        this._client = context.client ?? weatherClient();
        this._measurements = new Map();
        this.connect('style-changed', () => this._measurements.clear());
        this.connect('resource-scale-changed', () => this._measurements.clear());
        this._drawing = new St.DrawingArea();
        this.add_child(this._drawing);
        this._drawing.connectObject('repaint', () => this._paint(), 'style-changed', () => {
            this._measurements.clear();
            this._drawing.queue_repaint();
        }, this);
        // Current, four hourly, three daily icons. Owned children are only allocated
        // from vfunc_allocate; no allocation signals, CSS changes or synchronous getters.
        this._icons = Array.from({length: 8}, (_, i) => {
            const icon = new WeatherIcon(this._freeform && i === 0 ? 60 : 30);
            this.add_child(icon);
            return icon;
        });
        this._client?.connectObject('changed', () => this._update(), this);
        const release = watchClock(this, () => this._update());
        this.connect('notify::mapped', () => {
            if (!this.mapped || !this.visible) {
                if (this._idle)
                    GLib.source_remove(this._idle);
                this._idle = 0;
                return;
            }
            if (this._idle)
                return;
            this._idle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                this._idle = 0;
                if (this._alive && this.mapped && this.visible)
                    this._client?.update();
                return GLib.SOURCE_REMOVE;
            });
        });
        this.connect('destroy', () => {
            this._alive = false;
            if (this._idle)
                GLib.source_remove(this._idle);
            this._idle = 0;
            release();
            this._client?.disconnectObject(this);
            this._client = null;
        });
        this._update();
    }

    _update() {
        if (!this._alive)
            return;
        this._hasLocation = !!this._client?.available && this._client.hasLocation;
        this._data = previewWeather(this._client, this._preview);
        const entries = [this._data?.info, ...Array.from({length: 4}, (_, i) => this._data?.hourly[i]?.info),
            ...Array.from({length: 3}, (_, i) => this._data?.daily[i]?.info)];
        for (const [i, icon] of this._icons.entries())
            icon.gicon = entries[i] ? weatherGicon(entries[i]) : null;
        this.accessible_name = this._data?.sample ? 'Sample weather' : this._data ? `${this._data.location}, ${this._data.temperature}, ${this._data.condition}, ` +
            `high ${this._data.high}, low ${this._data.low}` : this._hasLocation ? 'Weather unavailable'
            : 'Weather unavailable. Set a location in Weather.';
        this._drawing.queue_repaint();
        this.queue_relayout();
    }

    _geometry(width, height) {
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const w = width / scale, h = height / scale;
        const footer = this._data?.attribution ? 20 : 0;
        const mode = this._freeform ? this._preview ? 'stadium' : h < 95 ? 'freeform-mini'
            : w > h * 1.7 ? 'pill' : 'stadium' : this._preview ? 'medium'
            : h < 150 + (w >= 290 ? footer : 0) ? 'mini' : w < 290 ? 'square'
                : h >= 270 + footer ? 'large' : 'medium';
        return {scale, w, h, mode};
    }

    _measure(value, size, weight = Pango.Weight.NORMAL) {
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const key = JSON.stringify([value, size, weight, scale]);
        const cache = this._measurements ??= new Map();
        if (cache.has(key))
            return cache.get(key);
        const layout = this.create_pango_layout(value);
        const font = this.get_theme_node().get_font().copy();
        font.set_family('Montserrat');
        font.set_absolute_size(size * Pango.SCALE);
        font.set_weight(weight);
        layout.set_font_description(font);
        const width = layout.get_pixel_extents()[0].width;
        // Resizing can generate many fractional font sizes. Bound per-widget storage.
        if (cache.size >= 256)
            cache.clear();
        cache.set(key, width);
        return width;
    }

    _layout(width, height) {
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const w = width / scale, h = height / scale;
        const factor = this._preview ? 1 : widgetContentScale(w, h, this._freeform ? 2 : 4, 2, this._spans);
        const footer = this._data?.attribution ? 20 : 0;
        const maxHeight = this._freeform ? 182 : h / factor >= 270 + footer ? 320 : 176 + footer;
        const group = widgetContentBox(w, h, this._freeform ? 2 : 4, 2,
            this._preview ? {w: this._freeform ? 2 : 4, h: 2} : this._spans, this._freeform ? 480 : 368, maxHeight);
        const cw = group.width / factor, ch = group.height / factor;
        const layout = this._baseLayout(cw * scale, ch * scale);
        const {x, y} = group;
        layout.icons = layout.icons.map(([ix, iy, iw, ih]) => [x + ix * factor, y + iy * factor, iw * factor, ih * factor]);
        layout.labels = layout.labels.map(label => ({...label, x: x + label.x * factor, y: y + label.y * factor,
            size: label.size * factor, maxWidth: label.maxWidth * factor, maxHeight: label.maxHeight * factor}));
        if (layout.panel) {
            const [px, py, pw, ph] = layout.panel;
            layout.panel = [x + px * factor, y + py * factor, pw * factor, ph * factor];
        }
        return {...layout, w, h, factor, group};
    }

    _baseLayout(width, height) {
        const geometry = this._geometry(width, height);
        const {w, h, mode} = geometry;
        const icons = Array.from({length: 8}, () => [0, 0, 0, 0]);
        const labels = [];
        const result = {...geometry, icons, labels, hourly: 0, daily: 0};
        if (w <= 0 || h <= 0)
            return result;
        const data = this._data;
        const label = (value, x, y, size, role = 'weatherText', weight = Pango.Weight.NORMAL,
            maxWidth = w - 32, align = 'start', ellipsize = false, maxHeight = size * 1.2) => {
            if (!ellipsize)
                size *= Math.min(1, Math.max(0, maxWidth) / Math.max(1, this._measure(value, size, weight)));
            const width = Math.min(maxWidth, this._measure(value, size, weight));
            labels.push({value, x: align === 'end' ? x - width / 2 : align === 'start' ? x + width / 2 : x,
                y, size, role, weight, maxWidth, maxHeight, ellipsize});
            return width;
        };
        const range = (x, y, size, gap, maxWidth, align = 'start') => {
            const high = this._measure(data.high, size), low = this._measure(data.low, size);
            const shrink = Math.min(1, maxWidth / (high + gap + low));
            const total = (high + gap + low) * shrink;
            const start = align === 'center' ? x - total / 2 : x;
            label(data.high, start, y, size * shrink, 'weatherText', Pango.Weight.NORMAL, high * shrink);
            label(data.low, start + (high + gap) * shrink, y, size * shrink,
                'weatherSecondary', Pango.Weight.NORMAL, low * shrink);
        };
        if (!data) {
            label(this._hasLocation ? 'Weather unavailable' : 'Set a location',
                w / 2, h / 2, Math.min(16, w / 12), 'weatherText', Pango.Weight.NORMAL, w - 32, 'center');
            return result;
        }
        if (mode === 'stadium') {
            const side = Math.min(w, h), cx = w / 2, cy = h / 2;
            // The rotated capsule contains a circle of radius 78/182 * side.
            // Keep both ink boxes inside it, even for negative/three-digit values.
            icons[0] = [cx - side * 0.14, cy + side * 0.03, side * 0.28, side * 0.28];
            label(data.temperature, cx, cy - side * 0.17, side * 0.4,
                'weatherText', Pango.Weight.MEDIUM, side * 0.58, 'center', false, side * 0.22);
            return result;
        }
        if (mode === 'freeform-mini') {
            const k = Math.min(1, w / 180, h / 60);
            icons[0] = [15 * k, (h - 32 * k) / 2, 32 * k, 32 * k];
            label(data.temperature, 74 * k, h / 2, 45 * k, 'weatherText', Pango.Weight.MEDIUM, w - 89 * k);
            return result;
        }
        if (mode === 'pill') {
            const k = Math.min(1, h / 140);
            const groupWidth = Math.min(w - 24, 260 * k), left = (w - groupWidth) / 2;
            icons[0] = [left, (h - 60 * k) / 2, 60 * k, 60 * k];
            const maxWidth = Math.max(1, groupWidth - 76 * k);
            const x = left + 76 * k + maxWidth / 2;
            const shrink = Math.min(1, maxWidth / this._measure(data.temperature, 70 * k, Pango.Weight.MEDIUM));
            const degree = data.temperature.endsWith('°') ? this._measure('°', 70 * k, Pango.Weight.MEDIUM) * shrink : 0;
            label(data.temperature, x, h / 2 - 12 * k, 70 * k, 'weatherText', Pango.Weight.MEDIUM, maxWidth, 'center');
            range(x - degree / 2, h / 2 + 39 * k, 18 * k, 14 * k, w * 0.5, 'center');
            return result;
        }
        if (mode === 'mini') {
            const k = Math.min(1, w / 140, h / 95), y = (h - 95 * k) / 2;
            icons[0] = [12 * k, (h - 30 * k) / 2, 30 * k, 30 * k];
            label(data.temperature, 52 * k, y + 32 * k, 46 * k,
                'weatherText', Pango.Weight.MEDIUM, w - 62 * k);
            range(52 * k, y + 71 * k, 14 * k, 6 * k, w - 62 * k);
            return result;
        }
        icons[0] = [16, 16, 30, 30];
        const preview = this._preview;
        const locationSize = preview ? 14 : 16, conditionSize = preview ? 18 : 20;
        label(data.location, w - 16, 16 + locationSize * 0.6, locationSize,
            'weatherText', Pango.Weight.NORMAL, w - 86, 'end', true);
        if (mode !== 'square')
            label(data.condition, w - 16, 16 + locationSize * 1.2 + conditionSize * 0.6, conditionSize,
                'weatherText', Pango.Weight.MEDIUM, w - 32, 'end', true);
        let bottom = h - 16;
        if (mode !== 'square' && !preview && data.attribution) {
            label(data.attribution, w / 2, bottom - 6, 10, 'weatherSecondary', Pango.Weight.NORMAL, w - 32, 'center', true);
            bottom -= 20;
        }
        if (mode === 'large' && data.daily.length) {
            const panelHeight = 16 + data.daily.length * 30 + (data.daily.length - 1) * 5;
            result.panel = [16, bottom - panelHeight, w - 32, panelHeight];
            bottom -= panelHeight + 8;
            const remaining = w - 86, nameWidth = remaining * 9 / 13;
            for (const [i, entry] of data.daily.entries()) {
                const y = result.panel[1] + 23 + i * 35;
                label(entry.date.format('%a'), 28, y, 18, 'weatherText', Pango.Weight.NORMAL, nameWidth);
                icons[i + 5] = [28 + nameWidth, y - 15, 30, 30];
                label(degrees(entry.high), 58 + nameWidth + remaining / 13, y, 18,
                    'weatherSecondary', Pango.Weight.NORMAL, remaining * 2 / 13, 'center');
                label(degrees(entry.low), 58 + nameWidth + remaining * 3 / 13, y, 18,
                    'weatherSecondary', Pango.Weight.NORMAL, remaining * 2 / 13, 'center');
                result.daily++;
            }
        }
        let currentWidth = w - 32;
        if (mode !== 'square') {
            const count = preview ? 3 : 4, tempSize = preview ? 16 : 18, hourSize = preview ? 12 : 14;
            const hours = data.hourly.slice(0, count).map(entry =>
                entry.date.format(timeFormat().startsWith('%H') ? '%H' : '%-I%p'));
            const natural = Math.max(30, ...data.hourly.slice(0, count).map(entry => this._measure(degrees(entry.value), tempSize)),
                ...hours.map(hour => this._measure(hour, hourSize)));
            const column = Math.min(natural, ((w - 32) * 0.62 - (count - 1) * 10) / count);
            const start = w - 16 - count * column - (count - 1) * 10;
            currentWidth = start - 24;
            for (const [i, entry] of data.hourly.slice(0, count).entries()) {
                const x = start + i * (column + 10) + column / 2;
                label(degrees(entry.value), x, bottom - hourSize * 1.2 - 30 - tempSize * 0.6, tempSize,
                    'weatherSecondary', Pango.Weight.NORMAL, column, 'center');
                icons[i + 1] = [x - 15, bottom - hourSize * 1.2 - 30, 30, 30];
                label(hours[i], x, bottom - hourSize * 0.6, hourSize,
                    'weatherSecondary', Pango.Weight.NORMAL, column, 'center');
                result.hourly++;
            }
        }
        const tempSize = preview ? 50 : 52, rangeSize = preview ? 16 : 18;
        label(data.temperature, 16, bottom - rangeSize * 1.2 - tempSize * 0.6, tempSize,
            'weatherText', Pango.Weight.MEDIUM, currentWidth);
        range(16, bottom - rangeSize * 0.6, rangeSize, 8, currentWidth);
        return result;
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const width = box.get_width(), height = box.get_height();
        this._drawing.allocate(new Clutter.ActorBox({x1: 0, y1: 0, x2: width, y2: height}));
        const {scale: s, icons} = this._layout(width, height);
        for (const [i, [x, y, width, height]] of icons.entries())
            this._icons[i].allocate(new Clutter.ActorBox({x1: x * s, y1: y * s, x2: (x + width) * s, y2: (y + height) * s}));
    }

    _paint() {
        const cr = this._drawing.get_context();
        try {
            const [width, height] = this._drawing.get_surface_size();
            if (width <= 0 || height <= 0)
                return;
            const layout = this._layout(width, height);
            const {scale: s, w, h, mode, labels, panel} = layout;
            this._paintedForecast = {hourly: layout.hourly, daily: layout.daily};
            this._inkBounds = [];
            cr.scale(s, s);
            if (mode === 'stadium') {
                const side = Math.min(w, h);
                cr.save(); cr.translate(w / 2, h / 2); cr.rotate(-Math.PI / 4);
                // Reconstruct the 182-unit stadium with 78-unit end caps.
                const long = side * (156 + Math.hypot(26, 26)) / 182;
                const short = side * 156 / 182;
                cr.translate(-long / 2, -short / 2);
                rounded(cr, long, short, short / 2);
                cr.restore();
            } else {
                rounded(cr, w, h, this._freeform ? h / 2 : 28);
            }
            ink(cr, this, 'weatherFill'); cr.fill();
            if (panel) {
                cr.save(); cr.translate(panel[0], panel[1]);
                rounded(cr, panel[2], panel[3], 20);
                ink(cr, this, 'weatherForecast'); cr.fill(); cr.restore();
            }
            for (const {value, x, y, size, role, weight, maxWidth, maxHeight, ellipsize} of labels)
                this._inkBounds.push(text(cr, this, value, x, y, size, role, weight,
                    {maxWidth, maxHeight, ellipsize}));
        } finally {
            cr.$dispose();
        }
    }
});
