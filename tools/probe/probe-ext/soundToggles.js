// Runs only inside runprobe.sh's isolated keyfile backend; intercept audio.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import {ModalDialog} from 'resource:///org/gnome/shell/ui/modalDialog.js';

export async function soundToggles(ext, check, {featureReady, log}) {
    if (Main.sessionMode.currentMode === 'gdm') {
        check('sound-toggles: no alert adapter in GDM', !ext.stateObj._features.has('alert-sounds'));
        return;
    }
    check('sound-toggles: isolated keyfile settings', GLib.getenv('GSETTINGS_BACKEND') === 'keyfile');
    if (GLib.getenv('GSETTINGS_BACKEND') !== 'keyfile')
        throw new Error('sound-toggles requires the nested keyfile backend');
    const {clearSoundThemeCache, DISABLED, themeSoundPath} = await import(`file://${ext.path}/lib/soundTheme.js`);
    const {syncBundledSoundTheme} = await import(`file://${ext.path}/setup/soundTheme.js`);
    const {inheritsTheme, originalSoundTheme} = await import(`file://${ext.path}/lib/soundThemeWrapper.js`);
    const settings = ext.stateObj._settings;
    const sound = new Gio.Settings({schema_id: 'org.gnome.desktop.sound'});
    const banners = new Gio.Settings({schema_id: 'org.gnome.desktop.notifications'});
    const volumeKey = 'volume-sound-enabled';
    const volumeEvent = 'audio-volume-change';
    const keys = ['notification-sounds-enabled', 'dialog-sounds-enabled', volumeKey];
    const saved = keys.map(key => settings.get_value(key));
    const savedEvents = sound.get_value('event-sounds'), savedBanners = banners.get_value('show-banners');
    const savedBannerBlock = Main.messageTray.bannerBlocked;
    const savedTheme = sound.get_user_value('theme-name');
    const savedOriginal = settings.get_value('charging-sound-theme-original');
    const savedBase = inheritsTheme(sound.get_string('theme-name'))
        ? originalSoundTheme(settings, sound) : sound.get_string('theme-name');
    // Spec 29 Rev 5 bundles Andromeda OS. Spec 58 Rev 4 gives each alert its own event.
    const names = ['message-new-instant', 'dialog-warning-auth', 'dialog-error-critical'];
    const player = global.display.get_sound_player();
    const fromFile = player.play_from_file, fromTheme = player.play_from_theme;
    const calls = [];
    const details = () => ({theme: sound.get_string('theme-name'),
        paths: Object.fromEntries(names.map(name => [name, themeSoundPath(name)])),
        volume: String(themeSoundPath(volumeEvent)),
        calls: calls.map(({name, file}) => ({name, file}))});
    const report = check;
    check = (label, passed) => report(label, passed, details(), true);
    const selectTheme = theme => {
        sound.set_string('theme-name', theme);
        clearSoundThemeCache();
        log(`sound-events: selected ${theme} ${JSON.stringify(details())}`);
    };
    let source, alerts, lastSound;
    try {
        await syncBundledSoundTheme(ext.path, {systemData: []});
        await featureReady(ext, 'sound-theme');
        settings.set_boolean(volumeKey, true);
        selectTheme('andromeda-os');
        check('sound-events: Andromeda OS keeps muted events silent', themeSoundPath('completion-rotation') === DISABLED);
        settings.set_boolean(volumeKey, false);
        check('sound-toggles: live volume key disables the volume change event', themeSoundPath(volumeEvent) === DISABLED);
        settings.set_boolean(volumeKey, true);
        check('sound-toggles: live volume key restores the volume change sound', typeof themeSoundPath(volumeEvent) === 'string');
        player.play_from_file = (file, _description, token) => calls.push({file: file.get_path(), token});
        player.play_from_theme = (name, _description, token) => calls.push({name, token});
        // Banner requests still reach the alert hook; avoid showing fixture UI.
        Main.messageTray.bannerBlocked = true;
        for (const key of keys) settings.set_boolean(key, true);
        sound.set_boolean('event-sounds', true);
        banners.set_boolean('show-banners', true);
        alerts = await featureReady(ext, 'alert-sounds');
        calls.length = 0;
        lastSound = alerts._lastNotificationSound;
        source = new MessageTray.Source({title: 'Sound probe'});
        const notification = new MessageTray.Notification({source, title: 'App sound',
            sound: new MessageTray.Sound(Gio.File.new_for_path(`${ext.path}/sounds/andromeda-os/stereo/message-new-instant.oga`), null)});
        Main.messageTray.add(source);
        notification.playSound();
        check('sound-toggles: stock app sound is cancellable', calls.length === 1 && calls[0].token instanceof Gio.Cancellable);
        settings.set_boolean('notification-sounds-enabled', false);
        notification.playSound();
        check('sound-toggles: live notification key silences stock app sound', calls.length === 1 && calls[0].token?.is_cancelled());
        const authenticate = () => {
            const prompt = new ModalDialog({styleClass: 'andromeda-wifi-dialog',
                shouldFadeIn: false, shouldFadeOut: false, destroyOnClose: false});
            try {
                if (!prompt.open())
                    throw new Error('sound-events could not open the authentication fixture');
            } finally {
                prompt.close();
                prompt.destroy();
            }
        };
        const themeStart = calls.length;
        authenticate();
        const dialog = calls.at(-1)?.token, count = calls.length;
        check('sound-events: authentication uses dialog-warning-auth',
            count === themeStart + 1 && calls.at(-1)?.name === 'dialog-warning-auth');
        settings.set_boolean('dialog-sounds-enabled', false);
        authenticate();
        check('sound-toggles: live dialog key cancels and silences', calls.length === count && dialog?.is_cancelled());
        notification.destroy();

        settings.set_boolean('notification-sounds-enabled', true);
        const arrival = properties => {
            alerts._lastNotificationSound = -Infinity;
            // Keep the source alive between arrivals. Shell destroys it when its
            // last notification is removed, so tear down all fixtures together.
            source.addNotification(new MessageTray.Notification({source, title: 'Probe arrival', ...properties}));
        };
        source.app = {get_id: () => 'andromeda-probe-mail.desktop', get_app_info: () => {
            throw new Error('generic notification sound must not read desktop categories');
        }};
        arrival({});
        check('sound-events: email uses generic notification sound',
            calls.length === count + 1 && calls.at(-1)?.name === 'message-new-instant');
        source.app = null;
        source._appId = 'org.gnome.Settings';
        arrival({urgency: MessageTray.Urgency.CRITICAL});
        check('sound-events: system CRITICAL uses dialog-error-critical',
            calls.length === count + 2 && calls.at(-1)?.name === 'dialog-error-critical');
        const themed = calls.slice(themeStart).map(call => call.name);
        const fixtureDir = `${GLib.get_user_data_dir()}/sounds/andromeda-os/stereo`;
        check('sound-events: Andromeda OS fixture contains kept names', sound.get_string('theme-name') === 'andromeda-os' &&
            themed.length === names.length && names.every(name => themed.includes(name) &&
                themeSoundPath(name) === `${fixtureDir}/${name}.oga`));
        source._appId = 'gnome-power-panel';
        const beforeBattery = calls.length;
        arrival({urgency: MessageTray.Urgency.CRITICAL, gicon: new Gio.ThemedIcon({name: 'battery-caution-symbolic'})});
        check('sound-events: gsd-power owns battery sound', calls.length === beforeBattery);
    } finally {
        if (alerts?._enabled) alerts._lastNotificationSound = lastSound;
        source?.destroy();
        Main.messageTray.bannerBlocked = savedBannerBlock;
        player.play_from_file = fromFile;
        player.play_from_theme = fromTheme;
        for (const [i, key] of keys.entries()) settings.set_value(key, saved[i]);
        // Regenerate a selected wrapper against its previous base before restoring
        // the saved key value; selecting the wrapper alone would retain our fixture.
        sound.set_string('theme-name', savedBase);
        settings.set_value('charging-sound-theme-original', savedOriginal);
        if (savedTheme === null)
            sound.reset('theme-name');
        else
            sound.set_value('theme-name', savedTheme);
        clearSoundThemeCache();
        sound.set_value('event-sounds', savedEvents);
        banners.set_value('show-banners', savedBanners);
        await featureReady(ext);
    }
}
