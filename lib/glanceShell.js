import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {appMenuIcon} from './appIconMenu.js';
import {createGlanceSourceRegistry, GlanceSource} from './glanceSource.js';
import {TravelFetch} from './travelFetch.js';
import {TravelService} from './travelService.js';
import {exportTravelSettings} from './travelSettings.js';
import {travelStore} from './travelStore.js';
import {weatherClient} from './weather.js';

const glanceIcons = new Map();
const travelPace = {at: -Infinity};
function createTravel(settings) {
    const version = Extension.lookupByUUID('andromeda@kent').metadata.version;
    const language = GLib.get_language_names()[0].split(/[.@]/u, 1)[0].replaceAll('_', '-');
    return new TravelService({
        fetch: new TravelFetch(version),
        store: travelStore(),
        pace: travelPace,
        allowed: () => settings.get_boolean('glance-travel') && !Main.sessionMode.isLocked && !Main.sessionMode.isGreeter,
        language: language === 'C' ? 'en' : language,
        options: () => {
            const [name, lat, lon] = settings.get_value('glance-travel-start-place').deep_unpack();
            return {mode: settings.get_string('glance-travel-mode'), startType: settings.get_string('glance-travel-start'),
                start: name ? {lat, lon} : null, cleared: settings.get_int64('glance-travel-cleared')};
        },
    });
}

const registry = createGlanceSourceRegistry((settings, inputs) => {
    const travel = createTravel(settings);
    const source = new GlanceSource(settings, {
        ...inputs,
        sessionMode: Main.sessionMode,
        wallClock: Main.panel.statusArea.dateMenu._clock,
        weather: weatherClient(),
        notifications: new Gio.Settings({schema_id: 'org.gnome.desktop.notifications'}),
        clockSettings: new Gio.Settings({schema_id: 'org.gnome.desktop.interface'}),
        loadEvents: async () => (await import('./widgets/dashboard.js')).watchNextEvents,
        appMonitor: Gio.AppInfoMonitor.get(),
        travel,
    });
    const unexport = exportTravelSettings(settings, travel);
    source.connect('destroy', unexport);
    return source;
});

export function retainGlanceSource(settings) {
    return Main.sessionMode.isGreeter ? null : registry.retain(settings);
}

export function setGlanceClocks(list) {
    registry.setClocks(Main.sessionMode.isGreeter ? [] : list);
}

export function setGlancePhones(list) {
    registry.setPhones(Main.sessionMode.isGreeter ? [] : list);
}

export function syncGlanceIcon(icon, name) {
    let gicon = null;
    if (name) {
        if (!glanceIcons.has(name)) {
            const iconObject = name.startsWith('andromeda-')
                ? appMenuIcon(name.slice('andromeda-'.length, -'-symbolic'.length))
                : Gio.ThemedIcon.new(name);
            glanceIcons.set(name, iconObject);
        }
        gicon = glanceIcons.get(name);
    }
    if (icon.gicon !== gicon) {
        icon.gicon = null;
        icon.gicon = gicon;
    }
}
