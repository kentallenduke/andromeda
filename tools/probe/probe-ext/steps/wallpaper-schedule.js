import Gio from 'gi://Gio';
import GdkPixbuf from 'gi://GdkPixbuf';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {shellErrorLines} from '../shellLog.js';
import {out, poll, readShellLogSince, shellLogOffset, wait} from '../common.js';

// Wallpaper-only masks must sample the same pixels even at fractional stage positions.
// This fixture never reads/captures the backdrop in production; screenshots belong only here.
async function timeOfDayWallpaperProbe(ext, check) {
    if (Number(GLib.getenv('PROBE_SCALE') || 1) !== 1)
        return;
    if (!out || GLib.getenv('GSETTINGS_BACKEND') !== 'keyfile')
        throw new Error('The time-of-day probe requires the isolated probe settings backend');

    const {fakeProfiles} = await import(`file://${ext.path}/tools/probe/darkTheme.js`);
    const {addWallpaperBlur} = await import(`file://${ext.path}/lib/wallpaperBlur.js`);
    const state = ext.stateObj;
    const theme = await state.featureReady('dark-theme');
    const color = await state.featureReady('dynamic-color');
    const apps = state._powerSaverAnimations;
    const settings = state._settings;
    const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const background = new Gio.Settings({schema_id: 'org.gnome.desktop.background'});
    const saved = [[settings, ['dark-theme-schedule', 'dark-theme-override', 'dark-theme-override-until',
        'dark-theme-wallpaper-change', 'dark-theme-power-saver-restore', 'power-saver-animations-restore']],
    [desktop, ['color-scheme', 'enable-animations']], [background, ['picture-uri', 'picture-uri-dark', 'picture-options']]]
        .flatMap(([object, keys]) => keys.map(key => [object, key, object.get_value(key)]));
    const dir = Gio.File.new_for_path(out).get_child(`time-of-day-${GLib.uuid_string_random()}`);
    const light = dir.get_child('a-light.png'), dark = dir.get_child('b-dark.png');
    const xml = dir.get_child('time-of-day.xml');
    const assert = async (name, predicate, timeout = 6000) =>
        check(`time-of-day wallpaper: ${name}`, await poll(predicate, timeout, 50));
    await assert('profile initialized', () => state.powerSaver.ready);
    const {profile, prepareRestore, restore: restoreProfile} = fakeProfiles(state);
    const offset = shellLogOffset();
    const tile = () => [...theme._tiles][0];
    const sampled = file => color._seed !== null && color._wallpaper?.at(-1)?.[0] === file.get_uri();
    const scheme = () => desktop.get_string('color-scheme');
    let actor = null;
    let schemeSignal = 0;
    try {
        dir.make_directory(null);
        profile(false);
        theme.disable();
        settings.set_string('dark-theme-schedule', 'custom');
        settings.set_string('dark-theme-override', '');
        settings.set_int64('dark-theme-override-until', 0);
        desktop.set_string('color-scheme', 'prefer-dark');
        for (const [file, rgba] of [[light, 0xff9933ff], [dark, 0x2066afff]]) {
            const image = GdkPixbuf.Pixbuf.new(GdkPixbuf.Colorspace.RGB, false, 8, 8, 8);
            image.fill(rgba);
            image.savev(file.get_path(), 'png', [], []);
        }
        const start = GLib.DateTime.new_now_local();
        const starttime = start.format('<year>%Y</year><month>%m</month><day>%d</day>' +
            '<hour>%H</hour><minute>%M</minute><second>%S</second>');
        const phase = (from, to) => `<transition type="overlay"><duration>10</duration><from>${from}</from><to>${to}</to></transition>
            <static><duration>10</duration><file>${to}</file></static>`;
        const a = GLib.markup_escape_text(light.get_path(), -1), b = GLib.markup_escape_text(dark.get_path(), -1);
        GLib.file_set_contents(xml.get_path(), `<background><starttime>${starttime}</starttime>
            ${phase(b, a)}${phase(a, b)}</background>`);
        background.delay();
        background.set_string('picture-options', 'zoom');
        background.set_string('picture-uri', xml.get_uri());
        background.set_string('picture-uri-dark', xml.get_uri());
        background.apply();
        theme.enable();
        actor = new St.Widget({visible: false});
        const blur = addWallpaperBlur(actor, {monitorIndex: Main.layoutManager.primaryIndex});

        await assert('enable applies light and samples a-light', () => scheme() === 'default' && sampled(light));
        const lightSeed = color._seed;
        await assert('fade applies dark and samples b-dark while unlocked', () =>
            !Main.screenShield.locked && scheme() === 'prefer-dark' && sampled(dark) && color._seed !== lightSeed, 26000);
        const lightAt = start.to_unix() + 40;
        const end = GLib.DateTime.new_from_unix_local(lightAt).format(theme._sky.format());
        check('time-of-day wallpaper: dark tile uses the next light boundary', tile()?.subtitle === `Until ${end}`);
        check('time-of-day wallpaper: the tile time is published for Preferences',
            settings.get_int64('dark-theme-wallpaper-change') === lightAt);
        await assert('blur has the target image while the fade is active', () =>
            GLib.get_real_time() / 1000000 < start.to_unix() + 30 &&
            blur._samples.some(({entry}) => entry.key.includes(dark.get_uri())));

        desktop.set_string('color-scheme', 'default');
        await assert('a manual toggle records the next dark-state boundary', () =>
            settings.get_string('dark-theme-override') === 'off' &&
            settings.get_int64('dark-theme-override-until') === lightAt);
        await wait(3000);
        check('time-of-day wallpaper: override holds during the dark phase', scheme() === 'default' &&
            settings.get_string('dark-theme-override') === 'off');
        await assert('the next boundary clears the override and samples a-light', () =>
            !settings.get_string('dark-theme-override') && scheme() === 'default' && sampled(light), 22000);

        settings.set_string('dark-theme-schedule', 'none');
        let writes = 0;
        schemeSignal = desktop.connect('changed::color-scheme', () => writes++);
        await assert('none clears the tile subtitle, theme timer and published time', () => !tile()?.subtitle &&
            !theme._timer && settings.get_int64('dark-theme-wallpaper-change') === 0);
        await assert('none still samples b-dark at the next fade', () => sampled(dark), 26000);
        check('time-of-day wallpaper: none allows no theme writes at the boundary', scheme() === 'default' && writes === 0);
    } finally {
        if (schemeSignal)
            desktop.disconnect(schemeSignal);
        actor?.destroy();
        theme.disable();
        apps.disable();
        for (const [object, key, value] of saved)
            object.set_value(key, value);
        background.apply();
        prepareRestore();
        theme.enable();
        apps.enable();
        restoreProfile();
        await color.whenIdle();
        for (const file of [xml, light, dark]) {
            if (file.query_exists(null))
                file.delete(null);
        }
        if (dir.query_exists(null))
            dir.delete(null);
    }
    const errors = shellErrorLines(readShellLogSince(offset), /JS ERROR|CRITICAL/);
    check('time-of-day wallpaper: shell log clean of JS errors and criticals', errors.length === 0, errors);
}

export {timeOfDayWallpaperProbe};
