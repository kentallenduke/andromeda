import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GWeather from 'gi://GWeather';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {stable} from './a11y.js';
import {weatherIconName, weatherStrength} from './forecast.js';

// Android's At a Glance puts the current conditions after the date: "Wed, Oct 28 ☁ 62°".
// This reads the shell's own weather client, the one behind the date menu's forecast, so it
// follows the location and units chosen in GNOME Weather.

// GNOME refreshes the forecast only when the date menu opens; a date that's always on screen
// asks for one this often instead.
const REFRESH_SECONDS = 30 * 60;
const WEATHER_ICON_DIR = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent()
    .resolve_relative_path('icons/weather');
const weatherIcons = new Map();
const refreshers = new Map();

function retainRefresh(client) {
    let refresh = refreshers.get(client);
    if (!refresh) {
        const update = () => {
            if (Main.sessionMode.allowSettings)
                client.update();
            return GLib.SOURCE_CONTINUE;
        };
        refresh = {views: 0, id: GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, REFRESH_SECONDS, update)};
        refreshers.set(client, refresh);
        update();
    }
    refresh.views++;
    return () => {
        if (--refresh.views === 0) {
            GLib.source_remove(refresh.id);
            refreshers.delete(client);
        }
    };
}

// Share Shell's instance: WeatherClient has no destroy API.
export function weatherClient() {
    return Main.panel.statusArea.dateMenu?._weatherItem?._weatherClient ?? null;
}

// The current forecast, or null while there is none.
export function weatherInfo(client) {
    return client?.available && client.hasLocation && client.info.is_valid() ? client.info : null;
}

export function temperatureText(info) {
    const [ok, temperature] = info.get_value_temp(GWeather.TemperatureUnit.DEFAULT);
    return ok && Number.isFinite(temperature) ? `${Math.round(temperature)}°` : '';
}

export function currentWeatherIcon(info) {
    const icon = info.get_icon_name() ?? '';
    return weatherIconName(icon, weatherStrength(info, icon, GWeather));
}

// Hourly and Glance icons already have a name of their own.
export function weatherGicon(info, forecastName) {
    const name = forecastName || currentWeatherIcon(info);
    if (!weatherIcons.has(name)) {
        const file = WEATHER_ICON_DIR.get_child(`${name}.svg`);
        weatherIcons.set(name, file.query_exists(null) ? new Gio.FileIcon({file}) : null);
    }
    return weatherIcons.get(name) ??
        new Gio.ThemedIcon({name: forecastName ? `${forecastName}-symbolic` : info.get_symbolic_icon_name()});
}

// A colored icon and the temperature, styled like the date beside them. Hidden until the
// client has a forecast. Destroying the actor, or its parent, cleans it up.
export class WeatherBadge {
    constructor(styleClass, changed) {
        this._client = Main.panel.statusArea.dateMenu._weatherItem._weatherClient;
        this._valid = false;
        this._suppressed = false;
        this.actor = stable(new St.BoxLayout({style_class: styleClass, visible: false,
            y_align: Clutter.ActorAlign.CENTER}));
        this._icon = new St.Icon({style_class: 'chromeos-weather-icon', y_align: Clutter.ActorAlign.CENTER});
        this._temperature = new St.Label({y_align: Clutter.ActorAlign.CENTER});
        this._temperature.clutter_text.y_align = Clutter.ActorAlign.CENTER;
        this.actor.add_child(this._icon);
        this.actor.add_child(this._temperature);
        const releaseRefresh = retainRefresh(this._client);
        this._client.connectObject('changed', () => {
            this._sync();
            changed?.();
        }, this);
        this.actor.connect('destroy', () => {
            releaseRefresh();
            this._client.disconnectObject(this);
        });
        this._sync();
    }

    _sync() {
        const client = this._client;
        const info = client.info;
        const [valid, temp] = client.available && client.hasLocation && info.is_valid()
            ? info.get_value_temp(GWeather.TemperatureUnit.DEFAULT) : [false, 0];
        this._valid = valid;
        if (valid) {
            this._icon.gicon = weatherGicon(info);
            this._temperature.text = `${Math.round(temp)}°`;
            const condition = currentWeatherIcon(info) === 'weather-showers-heavy' ? 'Heavy rain' : info.get_sky();
            this.actor.accessible_name = `${condition} ${this._temperature.text}`;
        }
        this.actor.visible = valid && !this._suppressed;
    }

    setSuppressed(suppressed) {
        this._suppressed = suppressed;
        this.actor.visible = this._valid && !suppressed;
    }

    get text() {
        return this.actor.visible ? this.actor.accessible_name : '';
    }

    get conditions() {
        return this._valid ? {icon: this._icon.gicon, temperature: this._temperature.text} : null;
    }

    destroy() {
        this.actor.destroy();
    }
}
