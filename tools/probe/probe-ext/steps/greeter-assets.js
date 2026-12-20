import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {featureReady, out, poll} from '../common.js';

async function liveGreeterProbe(ext, check) {
    const launcher = new Gio.SubprocessLauncher({
        flags: Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE,
    });
    // Keep the helper's stderr available as a check for unexpected export warnings.
    launcher.unsetenv('JS_GC_PROFILE');
    const process = launcher.spawnv(['gjs', '-m', `${ext.path}/tools/probe/greeter-live-test.js`]);
    const [, stdout, stderr] = await new Promise(resolve => process.communicate_utf8_async(null, null, (source, result) =>
        resolve(source.communicate_utf8_finish(result))));
    check('greeter export: atomic files, scale, identity cache, coalescing, permissions and cancellation',
        process.get_successful(), {stdout, stderr});
    const feature = ext.stateObj._features.get('dynamic-color');
    if (!feature)
        return;
    const background = feature._background;
    const keys = ['picture-uri', 'picture-uri-dark'];
    const saved = keys.map(key => background.get_value(key));
    const settings = ext.stateObj._settings;
    const savedBlur = settings.get_value('popup-blur-enabled');
    const savedDynamic = settings.get_value('dynamic-color-enabled');
    const fixture = `${out}/live-export-wallpaper.png`;
    GLib.file_set_contents(fixture, GLib.base64_decode(
        'iVBORw0KGgoAAAANSUhEUgAAAAQAAAACCAIAAADwyuo0AAAAEElEQVR4nGOwCdCAIwZkDgBJ2gWhSEwHyAAAAABJRU5ErkJggg=='));
    try {
        for (const key of keys)
            background.set_string(key, Gio.File.new_for_path(fixture).get_uri());
        await feature.whenIdle();
        const directory = GLib.getenv('ANDROMEDA_PROBE_GREETER_LIVE_DIR');
        check('greeter export: user theming writes every live asset', ['wallpaper', 'cover.jpg', 'palette.json', 'state']
            .every(name => Gio.File.new_for_path(`${directory}/${name}`).query_exists(null)));
        const images = feature._liveGreeter.imageWrites;
        feature._queueApply();
        await feature.whenIdle();
        check('greeter export: second identical theme export does no image work', feature._liveGreeter.imageWrites === images);
        const theme = feature._installedTheme;
        // 4ca27618 stores the active generated files as a variant-specific set.
        const readSheets = () => [feature._installedSet.shell, feature._installedSet.extension].map(file =>
            new TextDecoder().decode(file.load_contents(null)[1]));
        const sheets = readSheets();
        const palettes = () => [`${GLib.get_user_cache_dir()}/andromeda/greeter-palette.json`, `${directory}/palette.json`]
            .map(path => JSON.parse(new TextDecoder().decode(Gio.File.new_for_path(path).load_contents(null)[1])));
        const before = palettes();
        const patched = blur => palettes().every((data, i) =>
            JSON.stringify(data) === JSON.stringify({...before[i], blur}));
        for (const blur of [false, true]) {
            settings.set_boolean('popup-blur-enabled', blur);
            check(`greeter export: extension listener patches blur ${blur} and keeps other fields`,
                await poll(() => patched(blur), 6000));
            const currentSheets = readSheets();
            check(`greeter export: blur ${blur} updates both palettes without theme/image work`,
                feature._installedTheme === theme && sheets.every((css, i) => css === currentSheets[i]) &&
                feature._liveGreeter.imageWrites === images);
        }
        const dedupe = feature._greeterExport;
        settings.set_boolean('popup-blur-enabled', false);
        check('greeter export: blur-only patch leaves full-export dedupe unchanged',
            await poll(() => patched(false), 6000) && feature._greeterExport === dedupe);
        feature._queueApply();
        await feature.whenIdle();
        check('greeter export: next full export keeps the current blur in both files',
            patched(false) && JSON.parse(feature._greeterExport).blur === false &&
            feature._liveGreeter.imageWrites === images);
        settings.set_boolean('dynamic-color-enabled', false);
        await featureReady(ext);
        check('greeter export: Dynamic Color is off for toggle test', !ext.stateObj._features.has('dynamic-color'));
        for (const blur of [true, false]) {
            settings.set_boolean('popup-blur-enabled', blur);
            check(`greeter export: Dynamic Color off still patches blur ${blur} in both files keeping other fields`,
                await poll(() => patched(blur), 6000));
        }
    } finally {
        settings.set_value('popup-blur-enabled', savedBlur);
        settings.set_value('dynamic-color-enabled', savedDynamic);
        keys.forEach((key, index) => background.set_value(key, saved[index]));
        await featureReady(ext);
        await ext.stateObj._features.get('dynamic-color')?.whenIdle();
    }
}

export {liveGreeterProbe};
