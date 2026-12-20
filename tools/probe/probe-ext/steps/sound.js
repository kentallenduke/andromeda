import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import {featureReady} from '../common.js';

async function soundThemeProbe(ext, check) {
    check('sound-theme: isolated settings', GLib.getenv('GSETTINGS_BACKEND') === 'keyfile');
    const feature = await featureReady(ext, 'sound-theme');
    const settings = ext.stateObj.getSettings();
    const sound = new Gio.Settings({schema_id: 'org.gnome.desktop.sound'});
    const {originalSoundTheme} = await import(`file://${ext.path}/lib/soundThemeWrapper.js`);
    const {themeSound} = await import(`file://${ext.path}/lib/soundTheme.js`);
    const {logoutSoundFile, logoutSoundWait} = await import(`file://${ext.path}/lib/sessionExitSound.js`);
    let disabled = false;
    try {
        const base = originalSoundTheme(settings, sound);
        const current = sound.get_string('theme-name');
        check('sound-theme: guard keeps the base', current === (base === '__custom' ? 'andromeda' : base));
        // A fake receiver captures the redirect without playing audio; absent
        // targets' original-file fallbacks have display-free unit coverage.
        for (const [file, name] of [['device-added', 'device-added'], ['device-removed', 'device-removed'],
            ['screen-capture', 'completion-rotation']]) {
            if (themeSound(name, null) !== null) {
                const result = Meta.SoundPlayer.prototype.play_from_file.call({play_from_theme: event => event},
                    Gio.File.new_for_path(`${global.datadir}/sounds/${file}.oga`), 'Probe sound', null);
                check(`sound-theme: fixed file ${file}`, result === name);
            }
        }
        check('sound-theme: logout file and bounded duration',
            (logoutSoundFile()?.query_exists(null) ?? true) && logoutSoundWait(true) >= 500 && logoutSoundWait(true) <= 4000);
        disabled = true;
        feature.disable();
        check('sound-theme: last client restores base', sound.get_string('theme-name') === (current === 'andromeda' ? base : current));
    } finally {
        if (disabled)
            feature.enable();
        await featureReady(ext);
    }
}

export {soundThemeProbe};
