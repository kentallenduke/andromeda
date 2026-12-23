import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {poll, wait} from '../common.js';

export async function lowBatterySaver(ext, check) {
    const {LowBatterySaver} = await import(`file://${ext.path}/lib/lowBatterySaver.js`);
    const settings = new Gio.Settings({settings_schema: ext.stateObj._settings.settings_schema,
        backend: Gio.memory_settings_backend_new()});
    const key = 'low-battery-profile-restore';
    let profile = 'balanced';
    let changed = null;
    const writes = [];
    const profiles = {
        ActiveProfileHolds: [],
        get ActiveProfile() { return profile; },
    };
    const upower = {OnBattery: true};
    const model = {
        profiles, upower,
        ref(callback) {
            changed = callback;
            return () => { changed = null; };
        },
        setProfile(value) {
            return new Promise((resolve, reject) => {
                writes.push({value, time: GLib.get_monotonic_time(), resolve, reject});
            });
        },
    };
    const saver = new LowBatterySaver(settings, model);
    try {
        saver.enable();
        profiles.ActiveProfileHolds = [{
            Profile: new GLib.Variant('s', 'power-saver'),
            ApplicationId: new GLib.Variant('s', 'org.gnome.SettingsDaemon.Power'),
            Reason: new GLib.Variant('s', 'Low battery'),
        }];
        changed();
        profile = 'power-saver';
        changed();
        profiles.ActiveProfileHolds = [];
        changed();
        check('low battery saver: dropped hold keeps the saved profile on battery',
            settings.get_string(key) === 'balanced' && !saver._timer && !writes.length);

        const chargerTime = GLib.get_monotonic_time();
        upower.OnBattery = false;
        changed();
        const timer = saver._timer;
        await wait(500);
        changed();
        check('low battery saver: unrelated updates keep the pending timeout', timer && saver._timer === timer);
        check('low battery saver: waits before restoring', !writes.length && settings.get_string(key) === 'balanced');
        const requested = await poll(() => writes.length > 0, 3000, 25);
        changed();
        check('low battery saver: sends one restore after two seconds and waits for the reply',
            requested && writes.length === 1 && writes[0].time - chargerTime >= 2000000 &&
            writes[0].value === 'balanced' && settings.get_string(key) === 'balanced' && !saver._timer);
        writes[0]?.reject(new Error('Test profile write rejected'));
        await wait(25);
        check('low battery saver: rejection keeps the key and leaves no timer',
            settings.get_string(key) === 'balanced' && !saver._timer);

        const retryTime = GLib.get_monotonic_time();
        changed();
        const retried = await poll(() => writes.length > 1, 3000, 25);
        check('low battery saver: a later update retries after two seconds',
            retried && writes.length === 2 && writes[1].time - retryTime >= 2000000 && writes[1].value === 'balanced');
        writes[1]?.resolve();
        await wait(25);
        check('low battery saver: an accepted write clears the key', !settings.get_string(key) && !saver._timer);

        settings.set_string(key, 'performance');
        changed();
        const pending = saver._timer;
        saver.disable(false);
        check('low battery saver: disable releases the model and removes the pending timeout',
            pending && !saver._timer && !changed && !GLib.MainContext.default().find_source_by_id(pending));
        check('low battery saver: temporary disable keeps the saved profile', settings.get_string(key) === 'performance');

        saver.enable();
        const inFlight = await poll(() => writes.length > 2, 3000, 25);
        saver.disable(false);
        writes[2]?.resolve();
        await wait(25);
        check('low battery saver: a reply after disable leaves the key and starts no timer',
            inFlight && settings.get_string(key) === 'performance' && !saver._timer);
    } finally {
        saver.disable(true);
    }
    check('low battery saver: turning the extension off clears the key', !settings.get_string(key));
}
