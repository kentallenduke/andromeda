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
import {weatherClient, weatherGicon} from './weather.js';
import {WeatherAlertService} from './weatherAlertService.js';
import {WeatherFetch} from './weatherFetch.js';
import {RainAmounts} from './rainAmounts.js';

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
    const extension = Extension.lookupByUUID('andromeda@kent');
    const {version} = extension.metadata;
    const power = extension.powerSaver;
    const monitor = Gio.NetworkMonitor.get_default();
    const environment = {
        network: () => ({online: monitor.network_available, metered: monitor.network_metered}),
        session: () => Main.sessionMode,
    };
    const alerts = new WeatherAlertService({...environment, fetch: new WeatherFetch(version),
        powerSaver: () => power.active});
    const rain = new RainAmounts({...environment, version});
    const weather = weatherClient();
    const source = new GlanceSource(settings, {
        ...inputs,
        sessionMode: Main.sessionMode,
        wallClock: Main.panel.statusArea.dateMenu._clock,
        weather,
        notifications: new Gio.Settings({schema_id: 'org.gnome.desktop.notifications'}),
        clockSettings: new Gio.Settings({schema_id: 'org.gnome.desktop.interface'}),
        loadEvents: async () => (await import('./widgets/dashboard.js')).watchNextEvents,
        appMonitor: Gio.AppInfoMonitor.get(),
        travel, alerts, rain,
    });
    // A late reply also changes the hourly icons, even if the Glance line stays the same.
    if (weather)
        rain.changed = () => weather.emit('changed');
    const sync = () => alerts.changed();
    monitor.connectObject('network-changed', sync, 'notify::network-metered', sync, source);
    power.subscribe(source, sync);
    const bus = Gio.DBus.system;
    const sleep = bus.signal_subscribe('org.freedesktop.login1', 'org.freedesktop.login1.Manager',
        'PrepareForSleep', '/org/freedesktop/login1', null, Gio.DBusSignalFlags.NONE,
        (_bus, _sender, _path, _interface, _signal, params) => {
            if (!params.deep_unpack()[0])
                alerts.resume();
        });
    source.connect('destroy', () => {
        monitor.disconnectObject(source);
        power.unsubscribe(source);
        bus.signal_unsubscribe(sleep);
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

export function syncGlanceUrgency(actor, {urgent, danger}) {
    for (const [name, active] of [['chromeos-glance-urgent', urgent], ['chromeos-glance-danger', danger]]) {
        if (active)
            actor.add_style_class_name(name);
        else
            actor.remove_style_class_name(name);
    }
}

export function syncGlanceIcon(icon, name) {
    let gicon = null;
    if (name) {
        if (!glanceIcons.has(name)) {
            const iconObject = name.startsWith('andromeda-')
                ? appMenuIcon(name.slice('andromeda-'.length, -'-symbolic'.length))
                : name.startsWith('weather-') && name !== 'weather-tornado-symbolic'
                    ? weatherGicon(null, name.replace(/-symbolic$/u, ''))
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
