import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {featureReady} from '../common.js';

async function appThemingReach(ext, check) {
    check('app-theming: isolated settings backend', GLib.getenv('GSETTINGS_BACKEND') === 'keyfile');
    const home = GLib.get_home_dir();
    check('app-theming: temporary HOME', GLib.path_get_basename(home).startsWith('probe-home.') &&
        GLib.get_user_data_dir() === `${home}/.local/share`);
    const settings = ext.stateObj._settings;
    const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const saved = new Map(['dynamic-color-enabled', 'dynamic-color-apps',
        'dynamic-color-style', 'dynamic-color-apps-style', 'dynamic-color-contrast'].map(key => [key, settings.get_value(key)]));
    const flatpak = Gio.File.new_for_path(`${GLib.get_user_data_dir()}/flatpak`);
    const adwaita = Gio.File.new_for_path(`${GLib.get_user_data_dir()}/icons/Adwaita`);
    const iconManifest = adwaita.get_child('.andromeda-tint');
    const folderPath = 'scalable/places/folder.svg';
    const directoryPath = 'scalable/mimetypes/inode-directory.svg';
    const computerPath = 'scalable/devices/computer.svg';
    const folder = adwaita.resolve_relative_path(folderPath);
    const directory = adwaita.resolve_relative_path(directoryPath);
    const computer = adwaita.resolve_relative_path(computerPath);
    const overrides = flatpak.get_child('overrides');
    const global = overrides.get_child('global');
    const state = Gio.File.new_for_path(`${GLib.get_user_data_dir()}/andromeda/flatpak-override.json`);
    const entries = ['xdg-config/gtk-3.0:ro', 'xdg-config/gtk-4.0:ro'];
    const feature = () => ext.stateObj._features.get('dynamic-color');
    const read = file => {
        try {
            return new TextDecoder('utf-8', {fatal: true}).decode(file.load_contents(null)[1]);
        } catch (error) {
            if (!error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
                check(`app-theming: read ${file.get_basename()}`, false, {error: error.message});
            return null;
        }
    };
    const readState = () => {
        try {
            const data = JSON.parse(read(state));
            if (!data || !Array.isArray(data.added))
                throw new Error('Missing or invalid ownership state');
            return data;
        } catch (error) {
            check('app-theming: read ownership state', false, {error: error.message});
            return null;
        }
    };
    const write = (file, text) => {
        if (text === null) {
            if (file.query_exists(null))
                file.delete(null);
            return;
        }
        GLib.mkdir_with_parents(file.get_parent().get_path(), 0o700);
        if (text.length)
            file.replace_contents(new TextEncoder().encode(text), null, false, Gio.FileCreateFlags.NONE, null);
        else
            file.replace(null, false, Gio.FileCreateFlags.NONE, null).close(null);
    };
    const keyFile = () => {
        try {
            const file = new GLib.KeyFile();
            file.load_from_file(global.get_path(), GLib.KeyFileFlags.NONE);
            return file;
        } catch (error) {
            check('app-theming: read global override', false, {error: error.message});
            return null;
        }
    };
    const filesystems = () => {
        try {
            return keyFile()?.get_string_list('Context', 'filesystems') ?? [];
        } catch (error) {
            check('app-theming: read filesystem entries', false, {error: error.message});
            return [];
        }
    };
    const settled = async () => {
        let source = 0;
        try {
            await Promise.race([
                (async () => {
                    for (;;) {
                        const current = await featureReady(ext, 'dynamic-color');
                        await current.whenIdle();
                        if (current === feature())
                            return;
                    }
                })(),
                new Promise((_resolve, reject) => {
                    source = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 10000, () => {
                        source = 0;
                        reject(new Error('Timed out waiting for app-theming writes'));
                        return GLib.SOURCE_REMOVE;
                    });
                }),
            ]);
        } catch (error) {
            check('app-theming: palette settled', false, {error: error.message});
        } finally {
            if (source)
                GLib.source_remove(source);
        }
    };
    const toggle = async enabled => {
        settings.set_boolean('dynamic-color-apps', enabled);
        await settled();
    };
    const palette = async style => {
        settings.set_string('dynamic-color-style', style);
        feature()._seed = 0xff808000;
        feature()._queueApply();
        await settled();
    };
    settings.set_boolean('dynamic-color-apps', false);
    settings.set_boolean('dynamic-color-enabled', true);
    await featureReady(ext, 'dynamic-color');
    await settled();
    const previousSeed = feature()._seed;
    const previousAccent = desktop.get_string('accent-color');
    const previousGlobal = read(global);
    const hadFlatpak = flatpak.query_exists(null);
    const hadOverrides = overrides.query_exists(null);
    try {
        desktop.set_string('accent-color', 'red');
        settings.set_string('dynamic-color-contrast', 'standard');
        write(global, null);
        await palette('standard');
        if (!hadFlatpak) {
            await toggle(true);
            check('app-theming: absent Flatpak installation is left absent',
                !flatpak.query_exists(null) && readState()?.added?.length === 0);
            await toggle(false);
        }
        GLib.mkdir_with_parents(flatpak.get_path(), 0o700);
        await toggle(true);
        check('app-theming: fresh global gets both read-only entries',
            JSON.stringify(filesystems()) === JSON.stringify(entries));
        check('app-theming: fresh ownership committed after apply',
            JSON.stringify(readState()?.added) === JSON.stringify(entries) &&
            readState()?.accent === 'red' && !readState()?.pending);
        check('app-theming: olive gets nearest named accent',
            ['yellow', 'green'].includes(desktop.get_string('accent-color')));
        const gtk4 = Gio.File.new_for_path(`${GLib.get_user_config_dir()}/gtk-4.0`);
        const gtk4Colors = gtk4.get_child('andromeda-colors.css');
        check('app-theming: GTK import shares the lifecycle',
            read(gtk4.get_child('gtk.css'))?.includes('@import url("andromeda-colors.css")'));
        check('app-theming: Chromium text fields are colored in both schemes',
            (read(gtk4Colors) ?? '').match(/\.background\.chromium textview\.view \{/g)?.length === 2);
        const standardFolder = read(folder);
        const standardDirectory = read(directory);
        const manifest = read(iconManifest);
        const listedIcons = new Set((manifest ?? '').split('\n'));
        // Spec 20 Rev 12 keeps Computer stock and removes the retired tint.
        const overlayChecks = {
            manifestReadable: manifest !== null,
            folderListed: listedIcons.has(folderPath),
            directoryListed: listedIcons.has(directoryPath),
            folderSvgPresent: Boolean(standardFolder?.includes('<svg')),
            directoryTintMarked: Boolean(standardDirectory?.includes('<!-- andromeda-tint -->')),
            computerAbsentFromManifest: !listedIcons.has(computerPath),
            computerAbsentFromOverlay: !computer.query_exists(null),
            indexThemeAbsent: !adwaita.get_child('index.theme').query_exists(null),
        };
        check('app-theming: Adwaita overlay has manifested folder icons and leaves Computer stock',
            Object.values(overlayChecks).every(Boolean), overlayChecks);
        await palette('neutral');
        check('app-theming: low chroma gets slate', desktop.get_string('accent-color') === 'slate');
        const neutralFolder = read(folder);
        const neutralDirectory = read(directory);
        settings.set_string('dynamic-color-apps-style', 'neutral');
        await palette('custom');
        check('app-theming: Custom uses the apps palette style for icons',
            neutralFolder && neutralFolder !== standardFolder && read(folder) === neutralFolder &&
            neutralDirectory && neutralDirectory !== standardDirectory && read(directory) === neutralDirectory);
        await palette('standard');
        check('app-theming: palette updates retain original accent and ownership',
            readState()?.accent === 'red' && readState()?.added?.length === 2);
        let accentChanges = 0;
        const signal = desktop.connect('changed::accent-color', () => accentChanges++);
        try {
            await palette('standard');
            check('app-theming: unchanged accent is not written', accentChanges === 0);
        } finally {
            desktop.disconnect(signal);
        }
        await toggle(false);
        check('app-theming: off undoes fresh global, state, accent and GTK theme',
            read(global) === null && read(state) === null && desktop.get_string('accent-color') === 'red' &&
            !gtk4Colors.query_exists(null));
        check('app-theming: turning off app colors removes the Adwaita overlay', !adwaita.query_exists(null));

        const original = '# Keep formatting and other groups.\n[Context]\nfilesystems=home;\nshared=network;\n\n' +
            '[Session Bus Policy]\norg.example.Keep=talk\n';
        write(global, original);
        await toggle(true);
        check('app-theming: home retained and unrelated text untouched',
            filesystems().includes('home') && entries.every(entry => filesystems().includes(entry)) &&
            read(global)?.replace(/^filesystems=.*$/m, 'filesystems=home;') === original);
        await toggle(false);
        check('app-theming: off restores original text exactly', read(global) === original);

        const preexisting = '[Context]\nfilesystems=home;xdg-config/gtk-4.0:ro;\n';
        for (const reapply of [false, true]) {
            const name = reapply ? 'reapply conflict' : 'apply conflict';
            write(global, original);
            if (reapply) {
                await toggle(true);
                write(global, original);
            }
            // Ensure the user's save gets a different etag even on a fast filesystem.
            global.set_attribute_uint64('time::modified', 1, Gio.FileQueryInfoFlags.NONE, null);
            const replace = Object.getOwnPropertyDescriptor(Gio.File.prototype, 'replace_contents_bytes_async');
            let pending = null;
            let attempts = 0;
            Gio.File.prototype.replace_contents_bytes_async = function (...args) {
                if (this.equal(state) && !pending) {
                    const next = JSON.parse(new TextDecoder().decode(args[0].get_data()));
                    if ((next.pending ?? next.added).length) {
                        pending = next;
                        write(global, preexisting);
                    }
                }
                if (this.equal(global))
                    attempts++;
                return replace.value.apply(this, args);
            };
            try {
                feature()._queueApply();
                await toggle(true);
            } finally {
                Object.defineProperty(Gio.File.prototype, 'replace_contents_bytes_async', replace);
            }
            check(`app-theming: ${name} journals additions as pending`,
                pending?.added.length === 0 && JSON.stringify(pending.pending) === JSON.stringify(entries));
            check(`app-theming: ${name} retries and owns only its successful addition`,
                attempts === 2 && JSON.stringify(readState()?.added) === JSON.stringify([entries[0]]) &&
                !readState()?.pending && entries.every(entry => filesystems().includes(entry)));
            await toggle(false);
            check(`app-theming: ${name} undo preserves the user's save`, read(global) === preexisting);
        }

        write(global, '');
        await toggle(true);
        await toggle(false);
        check('app-theming: originally empty file is restored exactly', read(global) === '');

        write(global, preexisting);
        await toggle(true);
        check('app-theming: pre-existing permission is not owned',
            JSON.stringify(readState()?.added) === JSON.stringify([entries[0]]));
        const disabling = feature();
        settings.set_boolean('dynamic-color-enabled', false);
        await disabling.whenIdle();
        check('app-theming: feature disable undo finished', !feature() && read(state) === null);
        check('app-theming: disabling dynamic color removes the Adwaita overlay', !adwaita.query_exists(null));
        check('app-theming: feature disable preserves pre-existing permission and restores accent',
            read(global) === preexisting && desktop.get_string('accent-color') === 'red');
        settings.set_boolean('dynamic-color-enabled', true);
        await featureReady(ext, 'dynamic-color');
        await settled();
        check('app-theming: re-enable reapplies both permissions',
            entries.every(entry => filesystems().includes(entry)));
        await toggle(false);
        check('app-theming: re-enable still undoes exactly', read(global) === preexisting);

        write(global, '[Context]\n');
        await toggle(true);
        const laterGroup = '[Environment]\nKEEP=yes\n';
        write(global, read(global) + laterGroup);
        await toggle(false);
        check('app-theming: existing empty Context survives and empty key is removed',
            read(global) === `[Context]\n${laterGroup}`);
        write(global, laterGroup);
        await toggle(true);
        const userEdit = '[Session Bus Policy]\norg.example.Later=talk\n';
        write(global, read(global) + userEdit);
        await toggle(false);
        check('app-theming: created empty Context removed and later edits retained',
            read(global) === laterGroup + userEdit && keyFile()?.has_group('Context') === false);
    } finally {
        if (!feature()) {
            settings.set_boolean('dynamic-color-apps', false);
            settings.set_boolean('dynamic-color-enabled', true);
            await featureReady(ext, 'dynamic-color');
        }
        await toggle(false);
        write(global, previousGlobal);
        if (!hadOverrides && overrides.query_exists(null))
            overrides.delete(null);
        if (!hadFlatpak && flatpak.query_exists(null))
            flatpak.delete(null);
        desktop.set_string('accent-color', previousAccent);
        feature()._seed = previousSeed;
        feature()._queueApply();
        const restoring = feature();
        for (const [key, value] of saved)
            settings.set_value(key, value);
        await featureReady(ext);
        if (feature())
            await settled();
        else {
            await restoring.whenIdle();
            check('app-theming: final undo finished', read(state) === null);
        }
    }
}

export {appThemingReach};
