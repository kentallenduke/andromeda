import Atk from 'gi://Atk';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import GWeather from 'gi://GWeather';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as LoginManager from 'resource:///org/gnome/shell/misc/loginManager.js';

import {measureText, text} from './clock.js';
import {allocateMeter, paintMeter, widgetScale} from './systemDrawing.js';
import {weatherClient} from './weather.js';

export function skyLocation(location) {
    if (!location?.has_coords()) return null;
    const [latitude, longitude] = location.get_coords();
    if (![latitude, longitude].every(Number.isFinite)) return null;
    const id = location.get_timezone_str();
    const timezone = (id ? GLib.TimeZone.new_identifier(id) : null) ?? GLib.TimeZone.new_local();
    return {latitude, longitude, timezone};
}

let timezoneWorld;
const timezoneCities = new Map();

export function timezoneCity(world, timezone) {
    if (world !== timezoneWorld) {
        timezoneWorld = world;
        timezoneCities.clear();
    }
    const cached = timezoneCities.get(timezone);
    if (cached !== undefined)
        return cached;

    const city = timezone.split('/').at(-1).replaceAll('_', ' ').toLowerCase();
    const visit = location => {
        if (location.get_level() === GWeather.LocationLevel.CITY) {
            // A city's children are weather stations.
            return location.has_coords() && location.get_timezone_str() === timezone &&
                location.get_english_name().toLowerCase() === city ? location : null;
        }
        for (let child = location.next_child(null); child; child = location.next_child(child)) {
            const found = visit(child);
            if (found) return found;
        }
        return null;
    };
    const found = visit(world);
    timezoneCities.set(timezone, found);
    return found;
}

// All instances share the stock clients and one settings object. No clock tick
// subscription: only timezone, resume, location and clock-format changes.
let shared = null;
export function watchSky(owner, changed) {
    if (!shared) {
        const client = weatherClient();
        const clock = Main.panel.statusArea.dateMenu?._clocksItem?._clock;
        const settings = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        const login = LoginManager.getLoginManager();
        shared = {client, clock, settings, login, users: 0, zone: null, fallback: null};
    }
    const source = shared;
    source.users++;
    source.client?.connectObject('changed', changed, owner);
    source.clock?.connectObject('notify::timezone', changed, owner);
    source.settings.connectObject('changed::clock-format', changed, owner);
    source.login.connectObject('prepare-for-sleep', (_manager, sleeping) => {
        if (!sleeping) changed('resume');
    }, owner);
    let alive = true;
    return {location() {
        const weather = source.client?.hasLocation ? skyLocation(source.client.info?.get_location()) : null;
        if (weather) return weather;
        const zone = GLib.TimeZone.new_local().get_identifier();
        if (zone !== source.zone) {
            source.zone = zone;
            source.fallback = skyLocation(timezoneCity(GWeather.Location.get_world(), zone));
        }
        return source.fallback;
    }, format: () => source.settings.get_string('clock-format') === '12h' ? '%-I:%M %p' : '%H:%M',
    destroy() {
        if (!alive) return;
        alive = false;
        for (const object of [source.client, source.clock, source.settings, source.login])
            object?.disconnectObject(owner);
        if (!--source.users) shared = null;
    }};
}

export function skyDay(now, timezone) {
    const local = GLib.DateTime.new_from_unix_utc(Math.floor(now / 1000)).to_timezone(timezone);
    const start = GLib.DateTime.new(timezone, local.get_year(), local.get_month(), local.get_day_of_month(), 0, 0, 0);
    return {local, midnight: start.add_days(1).to_unix() * 1000};
}

// Keep a prefix of the most useful lines. Never ask text() to shrink a line.
export function skyLines(actor, lines, width, height, scale) {
    const kept = [...lines];
    const lineHeight = 20 * scale, minimumDrawing = Math.min(width, height) * 0.45;
    while (kept.length && (kept.some(line => measureText(actor, line.value, line.size * scale).width > width) ||
        kept.length * lineHeight + minimumDrawing > height)) kept.pop();
    const drawing = Math.max(0, Math.min(width, height - kept.length * lineHeight));
    return {lines: kept, drawing, lineHeight, top: (height - drawing - kept.length * lineHeight) / 2};
}

export const SkyWidget = GObject.registerClass(
class SkyWidget extends St.Widget {
    _init(context = {}, title = '') {
        super._init({style_class: 'andromeda-widget andromeda-widget-local',
            x_expand: true, y_expand: true, clip_to_allocation: true, accessible_name: title});
        this.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._alive = true;
        this._preview = !!context.preview;
        this._spans = context.noteItem ?? {w: 2, h: 2};
        this._heading = title;
        // Keep the card surface on a normal widget: DrawingArea's content
        // replaces its background, including in the picker.
        this._drawing = new St.DrawingArea();
        this.add_child(this._drawing);
        this._drawing.connect('repaint', () => this._paint());
        this.connect('style-changed', () => this._drawing.queue_repaint());
        if (!this._preview) this._source = watchSky(this, () => this._refresh());
        this.connect('destroy', () => {
            this._alive = false;
            this._stop();
            this._source?.destroy();
        });
        this._refresh();
    }

    _stop() {
        if (this._timer) GLib.source_remove(this._timer);
        this._timer = 0;
    }

    hasCardAction() {
        return !this._preview && !this._location;
    }

    _refresh() {
        if (!this._alive) return;
        this._stop();
        const now = GLib.get_real_time() / 1000;
        this._location = this._preview ? null : this._source.location();
        if (this._preview) {
            this._sample();
        } else if (this._location) {
            const day = skyDay(now, this._location.timezone);
            const next = this._update(now, day);
            this._timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, Math.max(1, Math.ceil(next - now)), () => {
                this._timer = 0;
                this._refresh();
                return GLib.SOURCE_REMOVE;
            });
        } else {
            this._data = null;
            this.accessible_name = `${this._heading}, Set a location in Weather`;
        }
        this._drawing.queue_repaint();
    }

    _paint() {
        paintMeter(this._drawing, (cr, w, h) => {
            const s = widgetScale();
            if (!this._data) {
                const value = 'Set a location in Weather';
                if (measureText(this, value, 12 * s).width <= w)
                    text(cr, this, value, w / 2, h / 2, 12 * s);
                return;
            }
            this._draw(cr, w, h, s);
        });
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const w = box.get_width(), h = box.get_height();
        const inset = Math.min(12 * widgetScale(), w / 2, h / 2);
        allocateMeter(this._drawing, inset, inset, w - 2 * inset, h - 2 * inset);
    }
});
