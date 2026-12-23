import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {WeatherBadge} from './weather.js';
import {stableTree} from './a11y.js';
import {GlanceBadgeLayout} from './glanceLayout.js';
import {retainGlanceSource, syncGlanceIcon} from './glanceShell.js';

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
        this.actor = new St.Widget({style_class: `${styleClass} chromeos-glance-badge`, y_align: align,
            layout_manager: new GlanceBadgeLayout()});
        this.actor.hide();
        this._icon = new St.Icon({style_class: 'chromeos-weather-icon', y_align: align});
        const label = (style_class, ellipsize) => {
            const actor = new St.Label({style_class, y_align: align, clip_to_allocation: true});
            actor.clutter_text.ellipsize = ellipsize;
            return actor;
        };
        this._title = label('chromeos-glance-label', Pango.EllipsizeMode.END);
        this._place = label('chromeos-glance-place', Pango.EllipsizeMode.END);
        this._status = label('chromeos-glance-status', Pango.EllipsizeMode.NONE);
        for (const child of [this._icon, this._title, this._place, this._status])
            this.actor.add_child(child);
        stableTree(this.actor);
    }

    sync({title, place, status, icon, text, boarding = false}) {
        syncGlanceIcon(this._icon, icon);
        this._icon.visible = !!icon;
        for (const [label, value] of [[this._title, title], [this._place, place ? `· ${place}` : ''], [this._status, status]]) {
            if (label.text !== value)
                label.text = value;
            label.visible = !!value;
        }
        if (boarding)
            this.actor.add_style_class_name('chromeos-glance-boarding');
        else
            this.actor.remove_style_class_name('chromeos-glance-boarding');
        this.actor.accessible_name = text;
        this.actor.visible = !!text;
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
        this._glance?.source.connectObject('changed', () => this._syncGlance(), this);
        this._interface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        this._interface.connectObject(
            'changed::clock-format', () => this._syncClock(),
            'changed::clock-show-seconds', () => this._syncClock(), this);
        this._wallClock.connectObject(
            'notify::clock', () => this._syncClock(),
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
        if (glance) {
            glance.sync(this._glance.source.current.clockLine);
            box.add_child(glance.actor);
        }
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
                view.weather.setSuppressed(this._glance.source.current.clockLine.mode === 'replace');
                view.box.insert_child_below(view.weather.actor, view.glance.actor);
            } else if (!show && view.weather) {
                const {weather} = view;
                view.weather = null;
                weather.destroy();
            }
        }
        this._syncClock();
    }

    _syncGlance() {
        const {clockLine} = this._glance.source.current;
        for (const view of this._views) {
            view.glance.sync(clockLine);
            view.weather?.setSuppressed(clockLine.mode === 'replace');
        }
        this._syncClock();
    }

    _syncClock() {
        const now = wallClockNow(this._wallClock);
        const hours = this._interface.get_string('clock-format') === '12h' ? '%-l' : '%H';
        const seconds = this._interface.get_boolean('clock-show-seconds') ? ':%S' : '';
        const time = now.format(`${hours}:%M${seconds}`);
        const date = now.format('%a, %b %-d');
        const glance = this._glance?.source.current.clockLine;
        for (const view of this._views) {
            view.time.text = time;
            view.date.text = date;
            const weather = glance?.mode === 'replace' ? '' : view.weather?.text ?? '';
            view.box.accessible_name = [time, date, weather, glance?.text].filter(Boolean).join(' ');
        }
    }
}
