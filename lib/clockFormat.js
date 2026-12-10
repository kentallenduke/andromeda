import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {WeatherBadge} from './weather.js';
import {stable, stableTree} from './a11y.js';
import {retainGlanceSource} from './glanceSource.js';

let clockFormat;

function wallClockNow(wallClock) {
    return GLib.DateTime.new_now(wallClock?.timezone ?? GLib.TimeZone.new_local());
}

export function fullDateText(now = wallClockNow(Main.panel.statusArea.dateMenu?._clock)) {
    return now.format('%A, %B %-d, %Y');
}

export function createClockView(settings, dateMenu) {
    clockFormat ??= new ClockFormat(settings, dateMenu);
    return clockFormat.addView();
}

export class GlanceBadge {
    constructor(styleClass) {
        const align = Clutter.ActorAlign.CENTER;
        this.actor = stable(new St.BoxLayout({style_class: `${styleClass} chromeos-glance-badge`, y_align: align}));
        this.actor.hide();
        this.actor.add_child(new St.Icon({icon_name: 'x-office-calendar-symbolic',
            style_class: 'chromeos-weather-icon', y_align: align}));
        // Only the title ellipsizes; the countdown always shows whole.
        this._title = new St.Label({style_class: 'chromeos-glance-label', y_align: align});
        this._title.clutter_text.y_align = align;
        this._title.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        this._status = new St.Label({style_class: 'chromeos-glance-status', y_align: align});
        this._status.clutter_text.y_align = align;
        this._status.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        this.actor.add_child(this._title);
        this.actor.add_child(this._status);
        // The title hides under Hide event details; keep teardown free of AT-SPI CRITICALs.
        stableTree(this.actor);
    }

    sync(title, status) {
        if (this._title.text !== title)
            this._title.text = title;
        if (this._status.text !== status)
            this._status.text = status;
        this._title.visible = !!title;
        this.actor.visible = !!status;
    }
}

// All panel clocks follow the date menu's WallClock, including its time zone
// and the minute or second boundaries chosen by GNOME.
class ClockFormat {
    constructor(settings, dateMenu) {
        this._settings = settings;
        this._wallClock = dateMenu._clock;
        this._ellipsize = dateMenu._clockDisplay.clutter_text.ellipsize;
        this._views = new Set();
        this._glance = retainGlanceSource(settings);
        this._glance?.source.connectObject('changed', () => this._syncClock(), this);
        this._interface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        this._interface.connectObject(
            'changed::clock-format', () => this._syncClock(),
            'changed::clock-show-seconds', () => this._syncClock(), this);
        this._wallClock.connectObject(
            'notify::clock', () => {
                this._glance?.source.tick();
                this._syncClock();
            },
            'notify::timezone', () => this._syncClock(), this);
        settings.connectObject('changed::clock-left-weather', () => this._syncWeather(), this);
    }

    addView() {
        const box = new St.BoxLayout({style_class: 'clock chromeos-clock'});
        const [time, date] = [0, 1].map(() => {
            const label = new St.Label();
            label.clutter_text.y_align = Clutter.ActorAlign.CENTER;
            label.clutter_text.ellipsize = this._ellipsize;
            box.add_child(label);
            return label;
        });
        const glance = this._glance ? new GlanceBadge('chromeos-clock-weather') : null;
        if (glance)
            box.add_child(glance.actor);
        const view = {box, time, date, weather: null, glance};
        this._views.add(view);
        box.connect('destroy', () => {
            this._views.delete(view);
            if (!this._views.size) {
                this._settings.disconnectObject(this);
                this._interface.disconnectObject(this);
                this._wallClock.disconnectObject(this);
                if (this._glance) {
                    this._glance.source.disconnectObject(this);
                    this._glance.release();
                }
                clockFormat = null;
            }
        });
        this._syncWeather();
        return view;
    }

    _syncWeather() {
        const show = !Main.sessionMode.isGreeter && this._settings.get_boolean('clock-left-weather');
        for (const view of this._views) {
            if (show && !view.weather) {
                view.weather = new WeatherBadge('chromeos-clock-weather', () => this._syncClock());
                view.box.add_child(view.weather.actor);
            } else if (!show && view.weather) {
                const {weather} = view;
                view.weather = null;
                weather.destroy();
            }
        }
        this._syncClock();
    }

    _syncClock() {
        const now = wallClockNow(this._wallClock);
        const hours = this._interface.get_string('clock-format') === '12h' ? '%-l' : '%H';
        const seconds = this._interface.get_boolean('clock-show-seconds') ? ':%S' : '';
        const time = now.format(`${hours}:%M${seconds}`);
        const date = now.format('%a, %b %-d');
        const texts = this._glance?.source.current;
        const glance = texts?.clock ?? '';
        for (const view of this._views) {
            view.time.text = time;
            view.date.text = date;
            view.glance?.sync(texts.clockTitle, texts.clockStatus);
            view.weather?.setSuppressed(!!glance);
            const extra = glance || view.weather?.text || '';
            view.box.accessible_name = `${time} ${date} ${extra}`.trim();
        }
    }
}
