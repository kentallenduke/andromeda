import Gio from 'gi://Gio';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {appMenuIcon} from './appIconMenu.js';
import {createGlanceSourceRegistry, GlanceSource} from './glanceSource.js';
import {weatherClient} from './weather.js';

const glanceIcons = new Map();
const registry = createGlanceSourceRegistry((settings, inputs) => new GlanceSource(settings, {
    ...inputs,
    sessionMode: Main.sessionMode,
    wallClock: Main.panel.statusArea.dateMenu._clock,
    weather: weatherClient(),
    notifications: new Gio.Settings({schema_id: 'org.gnome.desktop.notifications'}),
    clockSettings: new Gio.Settings({schema_id: 'org.gnome.desktop.interface'}),
    loadEvents: async () => (await import('./widgets/dashboard.js')).watchNextEvents,
    appMonitor: Gio.AppInfoMonitor.get(),
}));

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
