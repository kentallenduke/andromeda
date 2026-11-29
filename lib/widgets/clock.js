import Atk from 'gi://Atk';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GnomeDesktop from 'gi://GnomeDesktop?version=4.0';
import GObject from 'gi://GObject';
import GWeather from 'gi://GWeather';
import Pango from 'gi://Pango';
import PangoCairo from 'gi://PangoCairo';
import St from 'gi://St';

let wallClock = null;
let clockSettings = null;
let clockUsers = 0;

// Calendar widgets also use the clock signal for midnight and format changes.
export function watchClock(owner, changed) {
    if (!clockUsers++) {
        wallClock = new GnomeDesktop.WallClock({time_only: true});
        clockSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    }
    const clock = wallClock, settings = clockSettings;
    clock.connectObject('notify::clock', changed, owner);
    settings.connectObject('changed::clock-format', changed, owner);
    let released = false;
    return () => {
        if (released)
            return;
        released = true;
        clock.disconnectObject(owner);
        settings.disconnectObject(owner);
        // A notification may be on the stack. Never force disposal of WallClock.
        if (!--clockUsers)
            wallClock = clockSettings = null;
    };
}

export function timeFormat(period = false) {
    // Googlebook clock widgets show "9:30" with no AM/PM, which also keeps 2x1 widgets from truncating.
    return clockSettings?.get_string('clock-format') === '12h' ? period ? '%-I:%M %p' : '%-I:%M' : '%H:%M';
}

export function ink(cr, actor, role) {
    const node = actor.get_theme_node();
    const [found, value] = node.lookup_color(`-widget-${role}`, true);
    const color = found ? value : node.get_foreground_color();
    cr.setSourceRGBA(color.red / 255, color.green / 255, color.blue / 255, color.alpha / 255);
}

function textLayout(actor, value, size, weight) {
    const layout = actor.create_pango_layout(value);
    const font = actor.get_theme_node().get_font().copy();
    font.set_family('Montserrat');
    font.set_absolute_size(size * Pango.SCALE);
    font.set_weight(weight);
    layout.set_font_description(font);
    return layout;
}

export function measureText(actor, value, size, date = false) {
    const layout = textLayout(actor, value, size, date ? Pango.Weight.MEDIUM : Pango.Weight.NORMAL);
    const [bounds] = layout.get_pixel_extents();
    return {width: bounds.width, height: bounds.height, bearing: bounds.x, advance: layout.get_size()[0] / Pango.SCALE};
}

export function text(cr, actor, value, x, y, size, role = 'onSurface', weight = Pango.Weight.NORMAL, fit = null) {
    const layout = textLayout(actor, value, size, weight);
    if (fit?.unitScale) {
        const attrs = new Pango.AttrList();
        for (const [i, character] of [...value].entries()) {
            if (!/[hms ]/u.test(character)) continue;
            const attr = Pango.attr_scale_new(fit.unitScale);
            attr.start_index = i; attr.end_index = i + 1;
            attrs.insert(attr);
        }
        layout.set_attributes(attrs);
    }
    if (fit?.ellipsize && Number.isFinite(fit.maxWidth)) {
        layout.set_width(Math.max(1, fit.maxWidth) * Pango.SCALE);
        layout.set_ellipsize(Pango.EllipsizeMode.END);
        layout.set_single_paragraph_mode(true);
    }
    // Center ink, not the line box: fallback fonts have different ascenders.
    const [bounds] = layout.get_pixel_extents();
    ink(cr, actor, role);
    const shrink = Math.min(1, (fit?.maxWidth ?? Infinity) / Math.max(1, bounds.width),
        (fit?.maxHeight ?? Infinity) / Math.max(1, bounds.height));
    const width = fit?.width ?? bounds.width * shrink, height = fit?.height ?? bounds.height * shrink;
    const centerX = fit?.align === 'start' ? x + width / 2 : x;
    cr.save();
    cr.translate(centerX, y);
    if (bounds.width && bounds.height)
        cr.scale(width / bounds.width, height / bounds.height);
    cr.moveTo(-bounds.x - bounds.width / 2, -bounds.y - bounds.height / 2);
    PangoCairo.show_layout(cr, layout);
    cr.restore();
    return {x: centerX - width / 2, y: y - height / 2, width, height, fontSize: size * shrink};
}

export function dateArc(value, center, radius, size, measure = null) {
    const glyphs = [...value], lower = Math.cos(center) < 0;
    const metrics = glyphs.map(glyph => measure?.(glyph, size, true) ?? {width: size * 0.58});
    // Expand the whole run equally to clear the inner curved edge; per-letter
    // height corrections distort spacing between narrow and wide glyphs.
    const stretch = radius / Math.max(1, radius - Math.max(...metrics.map(b => b.height ?? 0)) / 2);
    const advances = metrics.map(b => (b.advance ?? b.width) * stretch);
    let offset = -advances.reduce((sum, advance) => sum + advance, 0) / 2;
    return glyphs.map((glyph, i) => {
        // Pango's advance includes side bearings and spaces. The painter centers
        // ink, so place that center within its advance instead of widening an i
        // or treating the space's empty ink box as another full-width letter.
        const b = metrics[i], midpoint = b.bearing === undefined ? advances[i] / 2 : (b.bearing + b.width / 2) * stretch;
        const angle = center + (offset + midpoint) / radius * (lower ? -1 : 1);
        offset += advances[i];
        return {glyph, x: radius * Math.sin(angle), y: -radius * Math.cos(angle),
            rotation: angle + (lower ? Math.PI : 0)};
    });
}

// Pure geometry with injected font metrics; all dimensions, including the
// readability floors, use the DrawingArea's scaled surface coordinates.
export function clockLayout(kind, width, height, scale, date, times, measure, heading = null) {
    const stacked = kind === 'clock-stacked', simple = kind === 'digital-clock', city = kind === 'clock-city';
    // Broaden the smallest stacked stadium to make room for native-size dates;
    // larger cards retain the source's intrinsic 338:464 ratio.
    const w = stacked ? Math.min(width, Math.max(height * 338 / 464, 96 * scale)) : width;
    const h = stacked ? Math.min(height, width * 464 / 338) : height;
    const radius = simple ? Math.min(28 * scale, w / 2, h / 2) : Math.min(w, h) * (city ? 0.17 : 0.5);
    const card = {x: (width - w) / 2, y: (height - h) / 2, width: w, height: h, radius};
    const s = Math.min(w / (stacked ? 130 : city ? 150 : 180), h / (stacked ? 180 : simple ? 80 : city ? 150 : 130));
    const desired = (stacked ? 55 : simple ? 48 : city ? 47 : 58) * s;
    const compact = stacked && h < 96 * scale;
    const padding = (compact ? 2 : 4) * scale, gap = (compact ? 2 : 4) * scale;
    const pack = (value, dateSize, timeSize) => {
        const dateBox = {value, fontSize: dateSize, ...measure(value, dateSize, true)};
        const timeBoxes = times.map(value => ({value, fontSize: timeSize, ...measure(value, timeSize)}));
        const title = heading === null ? null : {value: heading, fontSize: 12 * scale, ...measure(heading, 12 * scale, true)};
        if (title) title.width = Math.min(title.width, w - padding * 2);
        const boxes = title ? [title, ...timeBoxes, dateBox] : simple ? [...timeBoxes, dateBox] : [dateBox, ...timeBoxes];
        const r = Math.max(0, radius - padding);
        let offset = 0, top = 0, bottom = h;
        for (const b of boxes) {
            if (b.width > w - padding * 2) return null;
            // A wide date must clear the stadium's curved corners as well as
            // the actor's rectangular allocation.
            const dx = Math.max(0, b.width / 2 - (w / 2 - padding - r));
            const inset = padding + r - Math.sqrt(Math.max(0, r * r - dx * dx));
            top = Math.max(top, inset - offset);
            bottom = Math.min(bottom, h - inset - offset - b.height);
            b.x = (w - b.width) / 2; b.y = offset;
            offset += b.height + gap;
        }
        if (top > bottom) return null;
        const y = Math.max(top, Math.min(bottom, (h - offset + gap) / 2));
        for (const b of boxes) b.y += y;
        return {card, date: dateBox, times: timeBoxes, heading: title};
    };
    const fit = (value, dateSize) => {
        let low = dateSize * 1.6, high = Math.max(low, desired);
        let result = pack(value, dateSize, high);
        if (result) return result;
        result = pack(value, dateSize, low);
        if (!result) return null;
        for (let i = 0; i < 12; i++) {
            const middle = (low + high) / 2, candidate = pack(value, dateSize, middle);
            if (candidate) { low = middle; result = candidate; } else { high = middle; }
        }
        return result;
    };
    const words = date.split(' ');
    // Keep the entire date. Narrow stacked faces can use two lines instead
    // of squeezing the letters below the floor or dropping the month/day.
    const variants = words.slice(1).map((_word, i) => `${words.slice(0, i + 1).join(' ')}\n${words.slice(i + 1).join(' ')}`);
    variants.push(words.join('\n'));
    for (const size of [Math.max(13 * scale, desired * 0.32), 13 * scale]) {
        for (const value of [date, ...variants]) {
            const result = fit(value, size);
            if (result) return result;
        }
    }
    return null;
}

export function analogDateLayout(face, diameter, scale, value, center, measure) {
    const fontSize = Math.max(12 * scale, diameter * 0.1);
    if (face === 'minimal') {
        const bounds = measure(value, fontSize, true), padding = 2 * scale;
        const width = Math.max(diameter * 36 / 182, bounds.width + padding * 2);
        const height = Math.max(diameter * 24 / 182, bounds.height + padding * 2);
        const x = Math.min(diameter * (154 / 182 - 0.5), diameter / 2 - width / 2 - padding);
        return {fontSize, window: {x: x - width / 2, y: -height / 2, width, height},
            date: {x: x - bounds.width / 2, y: -bounds.height / 2, ...bounds}};
    }
    const sizes = [...value].map(glyph => measure(glyph, fontSize, true));
    const clearance = Math.max(...sizes.map(b => Math.hypot(b.width, b.height) / 2)) + 2 * scale;
    const radius = Math.min(diameter * 7 / 19, diameter / 2 - clearance);
    return {fontSize, radius, glyphs: dateArc(value, center, radius, fontSize, measure)};
}

export function rounded(cr, width, height, radius) {
    const r = Math.min(radius, width / 2, height / 2);
    cr.newSubPath();
    cr.arc(width - r, r, r, -Math.PI / 2, 0);
    cr.arc(width - r, height - r, r, 0, Math.PI / 2);
    cr.arc(r, height - r, r, Math.PI / 2, Math.PI);
    cr.arc(r, r, r, Math.PI, Math.PI * 1.5);
    cr.closePath();
}

function lobedDial(lobes, depth, power) {
    // The unit radius is 1 - depth * ((1 - cos(lobes * angle)) / 2) ** power.
    // Measure the angle clockwise from 12 o'clock, where the first lobe peaks.
    const count = lobes * 24;
    const points = Array.from({length: count}, (_, i) => {
        const angle = i * 2 * Math.PI / count;
        const radius = 1 - depth * ((1 - Math.cos(lobes * angle)) / 2) ** power;
        return [radius * Math.sin(angle), -radius * Math.cos(angle)];
    });

    // Convert the closed Catmull–Rom spline to cubic Bézier segments.
    return points.map(([x, y], i) => {
        const [prevX, prevY] = points[(i + count - 1) % count];
        const [nextX, nextY] = points[(i + 1) % count];
        const [afterX, afterY] = points[(i + 2) % count];
        return [x + (nextX - prevX) / 6, y + (nextY - prevY) / 6,
            nextX - (afterX - x) / 6, nextY - (afterY - y) / 6, nextX, nextY];
    });
}

const LOBED_DIALS = new Map([
    ['scallop', lobedDial(12, 0.07, 1.6)],
    ['clover', lobedDial(4, 0.13, 2.5)],
]);

export const ClockWidget = GObject.registerClass(
class ClockWidget extends St.DrawingArea {
    _init(context = {}) {
        super._init({style_class: 'andromeda-widget andromeda-widget-clock', x_expand: true, y_expand: true});
        this.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._kind = context.kind ?? 'clock-analog';
        this._face = context.face ?? 'scallop';
        this._cities = [];
        if (this._kind === 'clock-cities')
            this._watchCities();
        this._alive = true;
        this.connect('repaint', () => this._paint());
        this.connect('style-changed', () => this.queue_repaint());
        const update = () => {
            if (!this._alive)
                return;
            const now = GLib.DateTime.new_now_local();
            const minute = `${Math.floor(now.to_unix() / 60)}:${timeFormat()}`;
            if (minute === this._minute)
                return;
            this._minute = minute;
            this.accessible_name = `${now.format(timeFormat())}, ${now.format('%a, %b %-d')}`;
            this.queue_repaint();
        };
        const release = watchClock(this, update);
        this.connect('notify::mapped', () => this._syncSeconds());
        this.connect('notify::visible', () => this._syncSeconds());
        this.connect('destroy', () => {
            this._alive = false;
            this._stopSeconds();
            release();
            this._citySettings?.disconnectObject(this);
            this._citySettings = null;
        });
        update();
    }

    _stopSeconds() {
        if (this._seconds)
            GLib.source_remove(this._seconds);
        this._seconds = 0;
    }

    _syncSeconds() {
        this._stopSeconds();
        if (!this._alive || this._kind !== 'clock-analog' || !this.mapped || !this.visible)
            return;
        this.queue_repaint();
        // One shot, aligned to wall time; remapping never inherits a stale tick.
        const delay = 1000 - Math.floor(GLib.get_real_time() / 1000) % 1000;
        this._seconds = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
            this._seconds = 0;
            this._syncSeconds();
            return GLib.SOURCE_REMOVE;
        });
    }

    _paint() {
        const cr = this.get_context();
        try {
            const [width, height] = this.get_surface_size();
            if (width <= 0 || height <= 0)
                return;
            const now = GLib.DateTime.new_now_local();
            if (this._kind === 'clock-analog')
                this._analog(cr, width, height, now);
            else
                this._digital(cr, width, height, now);
        } finally {
            cr.$dispose();
        }
    }

    _watchCities() {
        const schema = Gio.SettingsSchemaSource.get_default().lookup('org.gnome.clocks', true);
        if (!schema)
            return;
        this._citySettings = new Gio.Settings({settings_schema: schema});
        const update = () => {
            this._cities = this._citySettings.get_value('world-clocks').deepUnpack().flatMap(city => {
                try {
                    const location = GWeather.Location.get_world().deserialize(city.location);
                    const zone = location?.get_timezone()?.get_tzid();
                    return zone ? [{name: location.get_city_name() || location.get_name(), zone}] : [];
                } catch (_) {
                    return [];
                }
            });
            this.queue_repaint();
        };
        this._citySettings.connectObject('changed::world-clocks', update, this);
        update();
    }

    _digital(cr, width, height, now) {
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const measure = (value, size, date) => measureText(this, value, size, date);
        if (this._kind === 'clock-cities' && this._cities.length) {
            const cities = this._cities;
            const columns = Math.min(cities.length, Math.max(1, Math.floor(width / (96 * scale))));
            const rows = Math.min(2, Math.max(1, Math.floor(height / (96 * scale))), Math.ceil(cities.length / columns));
            const side = Math.min(width / columns, height / rows);
            const w = side, h = side;
            cr.translate((width - columns * side) / 2, (height - rows * side) / 2);
            for (const [i, city] of cities.slice(0, columns * rows).entries()) {
                const dt = city.zone ? now.to_timezone(GLib.TimeZone.new_identifier(city.zone)) : now;
                const layout = clockLayout('clock-city', w - 8 * scale, h - 8 * scale, scale,
                    dt.format(timeFormat().startsWith('%H') ? '%a' : '%p · %a'), [dt.format(timeFormat())], measure, city.name);
                if (!layout) continue;
                cr.save();
                cr.translate(i % columns * w, Math.floor(i / columns) * h);
                rounded(cr, layout.card.width, layout.card.height, layout.card.radius);
                ink(cr, this, dt.get_hour() >= 6 && dt.get_hour() < 18 ? 'cityDay' : 'cityNight');
                cr.fill();
                const {heading, date, times: [time]} = layout;
                const x = layout.card.width / 2;
                text(cr, this, heading.value, x, heading.y + heading.height / 2, heading.fontSize,
                    'label', Pango.Weight.MEDIUM, {maxWidth: heading.width, ellipsize: true});
                text(cr, this, time.value, x, time.y + time.height / 2, time.fontSize, 'cityTime');
                text(cr, this, date.value, x, date.y + date.height / 2, date.fontSize, 'label', Pango.Weight.MEDIUM);
                cr.restore();
            }
            return;
        }
        const times = this._kind === 'clock-stacked'
            ? [now.format(timeFormat().startsWith('%H') ? '%H' : '%-I'), now.format('%M')]
            : [now.format(timeFormat())];
        const layout = clockLayout(this._kind, width, height, scale, now.format('%a, %b %-d'), times,
            measure);
        if (!layout) return;
        const {card, date} = layout;
        cr.translate(card.x, card.y);
        rounded(cr, card.width, card.height, card.radius);
        ink(cr, this, 'face');
        cr.fill();
        this._dateBounds = text(cr, this, date.value, card.width / 2, date.y + date.height / 2,
            date.fontSize, 'label', Pango.Weight.MEDIUM);
        this._timeBounds = layout.times.map((b, i) => text(cr, this, b.value, card.width / 2, b.y + b.height / 2,
            b.fontSize, this._kind === 'clock-stacked' && i === 0 ? 'digitalHour' : 'digital'));
    }

    _analog(cr, width, height, now) {
        const d = Math.min(width, height), r = d / 2;
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const measure = (value, size, date) => measureText(this, value, size, date);
        // DrawingArea surface getters are only valid during repaint. Keep the
        // painted dimensions beside the ink bounds for visibility checks.
        this._dialRadius = r;
        cr.translate(width / 2, height / 2);
        const contour = LOBED_DIALS.get(this._face);
        if (contour) {
            cr.save();
            cr.scale(r, r);
            cr.moveTo(0, -1);
            for (const segment of contour)
                cr.curveTo(...segment);
            cr.closePath();
            cr.restore();
        } else {
            cr.arc(0, 0, r, 0, 2 * Math.PI);
        }
        ink(cr, this, 'face');
        cr.fillPreserve();
        if (this._face === 'scallop') {
            ink(cr, this, 'outline');
            cr.setLineWidth(d / 380);
            cr.stroke();
        } else {
            cr.newPath();
        }
        this._dateBounds = null;
        this._dateGlyphBounds = [];
        this._numeralBounds = [];
        if (this._face === 'numbers') {
            // The source numerals are vector lettering, not 28%-of-radius text.
            // Fit the installed fallback to their actual 182-unit ink bounds.
            for (const [label, x, y, w, h] of [['12', 90.8, 43.05, 71.4, 53.3],
                ['3', 150.15, 94.5, 40.3, 55.8], ['6', 91.2, 144.5, 40, 56.6], ['9', 31.6, 94.5, 39.8, 56.1]])
                this._numeralBounds.push(text(cr, this, label, (x / 182 - 0.5) * d, (y / 182 - 0.5) * d,
                    d * 0.4, 'numeral', Pango.Weight.HEAVY, {width: w / 182 * d, height: h / 182 * d}));
        }
        if (this._face === 'minimal') {
            // 182-unit dial's 136..172 × 79..103 cutout, with the date behind it.
            const value = now.format('%-d');
            const layout = analogDateLayout(this._face, d, scale, value, 0, measure);
            const b = layout.window;
            cr.save();
            cr.translate(b.x, b.y);
            rounded(cr, b.width, b.height, d * 8 / 182);
            ink(cr, this, 'numeral');
            cr.fill();
            cr.restore();
            this._dateBounds = text(cr, this, value, layout.date.x + layout.date.width / 2, 0,
                layout.fontSize, 'dayText', Pango.Weight.MEDIUM);
        }
        const seconds = now.get_second();
        const minutes = now.get_minute() + seconds / 60;
        const hour = (now.get_hour() % 12 + minutes / 60) * Math.PI / 6;
        const minute = minutes * Math.PI / 30;
        const second = seconds * Math.PI / 30;
        let halo = false;
        const capsule = (angle, x, y, w, h, role, outline = false) => {
            cr.save();
            cr.rotate(angle);
            cr.translate(x * d, y * d);
            rounded(cr, w * d, h * d, w * d / 2);
            if (halo) {
                // Numeral's hands share the numerals' tone 30; a face-coloured
                // rim keeps them readable where they cross the lettering.
                ink(cr, this, 'face');
                cr.setLineWidth(d * 0.016);
                cr.strokePreserve();
            }
            ink(cr, this, role);
            if (outline) {
                cr.setLineWidth(d * 0.0167);
                cr.stroke();
            } else {
                cr.fill();
            }
            cr.restore();
        };
        if (this._face === 'scallop') {
            capsule(hour, -0.05 + 0.1 * 3 / 38, -0.25 + 0.3 / 114,
                0.1 * 32 / 38, 0.3 * 110 / 114, 'hourHand');
            capsule(minute, -0.05 + 0.1 * 3 / 38, -0.35 + 0.4 * 3 / 152,
                0.1 * 32 / 38, 0.4 * 146 / 152, 'minuteHand');
            cr.save(); cr.rotate(second);
            ink(cr, this, 'secondHand');
            cr.arc(0, -d * 0.4, d * 0.1 * 18 / 38, 0, 2 * Math.PI); cr.fill();
            cr.restore();
            // EEE d on the source's 14/19-radius path carried by date_clock's
            // second hand, opposite the seconds marker.
            const value = now.format('%a %-d');
            const layout = analogDateLayout(this._face, d, scale, value, second + Math.PI, measure);
            for (const {glyph, x: dx, y: dy, rotation} of layout.glyphs) {
                cr.save();
                cr.translate(dx, dy);
                cr.rotate(rotation);
                const b = text(cr, this, glyph, 0, 0, layout.fontSize, 'dateText', Pango.Weight.MEDIUM);
                const corners = [[b.x, b.y], [b.x + b.width, b.y], [b.x, b.y + b.height],
                    [b.x + b.width, b.y + b.height]].map(([x, y]) =>
                    [dx + x * Math.cos(rotation) - y * Math.sin(rotation), dy + x * Math.sin(rotation) + y * Math.cos(rotation)]);
                if (b.width && b.height)
                    this._dateGlyphBounds.push(corners);
                cr.restore();
            }
            const points = this._dateGlyphBounds.flat();
            const xs = points.map(p => p[0]), ys = points.map(p => p[1]);
            this._dateBounds = {x: Math.min(...xs), y: Math.min(...ys),
                width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys)};
        } else {
            const day = this._face === 'minimal';
            halo = this._face === 'numbers';
            capsule(hour, -0.05 + 0.1 * 2 / 18, day ? -0.3 + 0.35 * 3.5 / 69 : -0.313 + 0.346 * 0.5 / 63,
                0.1 * 14 / 18, day ? 0.35 * 62 / 69 : 0.346 * 62 / 63, 'hourHand', day);
            capsule(minute, -0.0105, -0.456 + 0.467 * 0.5 / 85, 0.021, 0.467 * 84 / 85, 'minuteHand');
            // Apply the inset AND the vector's internal bounds. The rod ends at
            // 45.637% of diameter, leaving 4.363% inside the circular dial.
            capsule(second, -0.0346 * 0.467 / 6, -0.4615 + 0.478 * 0.933 / 87,
                0.0346 * 0.934 / 6, 0.478 * (84 - 0.933) / 87, 'secondHand');
            cr.arc(0, d * (-0.4615 + 0.478 * 84 / 87), d * 0.0346 / 2, 0, 2 * Math.PI);
            if (halo) {
                ink(cr, this, 'face');
                cr.setLineWidth(d * 0.016);
                cr.strokePreserve();
            }
            ink(cr, this, 'secondHand');
            cr.fill();
        }
    }
});
