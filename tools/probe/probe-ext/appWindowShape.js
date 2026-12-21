import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

export async function appWindowShape(ext, check, {featureReady, motionPreferenceSettled, poll}) {
    const home = GLib.get_home_dir();
    const config = GLib.get_user_config_dir();
    const data = GLib.get_user_data_dir();
    const isolated = GLib.getenv('GSETTINGS_BACKEND') === 'keyfile' &&
        GLib.path_get_basename(home).startsWith('probe-home.') &&
        config === `${home}/.config` && data === `${home}/.local/share`;
    check('app window shape: isolated HOME and settings backend', isolated);
    if (!isolated)
        return;

    const {WINDOW_FILE, WINDOW_GLYPH_FILES, gtk4WindowCss, gtk3WindowCss, windowGlyphSvg} =
        await import(`file://${ext.path}/lib/appWindowShape.js`);
    const {buttonSides} = await import(`file://${ext.path}/lib/buttonLayout.js`);
    const {GTK_FILE, GTK_BLOCK_START, GTK_BLOCK_END, readText} = await import(`file://${ext.path}/lib/appColors.js`);
    const {PREVIEW_CSS_FILE} = await import(`file://${ext.path}/lib/wallpaperPreview.js`);
    const read = path => readText(Gio.File.new_for_path(path));
    const stateFile = Gio.File.new_for_path(`${data}/andromeda/window-shape.json`);
    const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const toolkits = ['gtk-4.0', 'gtk-3.0'];
    const colorImport = `@import url("${GTK_FILE}");`;
    const windowImport = `@import url("${WINDOW_FILE}");`;
    // GTK 4 also imports the Set Background preview (spec 82 Rev 11), whatever the window shape.
    const previewImport = `@import url("${PREVIEW_CSS_FILE}");`;
    const block = (shape, toolkit) => [GTK_BLOCK_START, colorImport, ...(shape ? [windowImport] : []),
        ...(toolkit === 'gtk-4.0' ? [previewImport] : []), GTK_BLOCK_END].join('\n');
    const settings = ext.stateObj._settings;
    const wm = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.preferences'});
    const motion = new Gio.Settings({schema_id: 'org.gnome.desktop.a11y.interface'});
    const layoutKey = 'button-layout';
    const shapeKey = 'app-window-shape';
    const appsKey = 'dynamic-color-apps';
    const keys = [shapeKey, appsKey];
    // The probe's isolated keyfile starts with the schema default for this key.
    const original = wm.get_default_value(layoutKey).deep_unpack();
    const feature = await featureReady(ext, 'dynamic-color');
    const settle = async () => {
        await feature.whenIdle();
        await motionPreferenceSettled(ext);
    };
    await settle();
    const saved = keys.map(key => settings.get_user_value(key));
    const savedMotion = motion.get_user_value('reduced-motion');
    const checkLayout = phase => {
        check(`app window shape: ${phase} keeps title bar buttons`,
            wm.get_string(layoutKey) === original && wm.get_user_value(layoutKey) === null);
        check(`app window shape: ${phase} leaves no layout journal`, !stateFile.query_exists(null));
    };
    const shapeFiles = toolkits.flatMap(toolkit => [WINDOW_FILE, ...WINDOW_GLYPH_FILES].map(name =>
        Gio.File.new_for_path(`${config}/${toolkit}/${name}`)));
    const shapeFilesRemoved = () => shapeFiles.every(file => !file.query_exists(null));
    const toggle = async (key, enabled) => {
        const applied = async () => {
            if (!settings.set_boolean(key, enabled))
                return false;
            await settle();
            // The file checks below distinguish an apply failure from a lost setting.
            if (!enabled)
                await poll(() => shapeFilesRemoved() || settings.get_boolean(key) !== enabled, 5000, 25);
            return true;
        };
        let accepted = await applied();
        // A client writing the shared test keyfile can restore an older value.
        // Retry only if the accepted change was actually overwritten.
        if (accepted && settings.get_boolean(key) !== enabled)
            accepted = await applied();
        const phase = `${key} ${enabled ? 'on' : 'off'}`;
        check(`app window shape: ${phase} stays set`, accepted && settings.get_boolean(key) === enabled);
        checkLayout(phase);
    };
    const checkStylesheets = async phase => {
        const dark = iface.get_string('color-scheme') === 'prefer-dark' ||
            iface.get_string('gtk-theme').toLowerCase().includes('dark');
        const {left: leftButtons, right: rightButtons} = buttonSides(wm.get_string(layoutKey));
        const options = {leftButtons, rightButtons};
        for (const [toolkit, css, fill] of [
            [toolkits[0], gtk4WindowCss(options), 'color-mix(in srgb, currentColor 12%, transparent)'],
            [toolkits[1], gtk3WindowCss(dark, options), 'alpha(currentColor, 0.12)'],
        ]) {
            const written = await read(`${config}/${toolkit}/${WINDOW_FILE}`);
            check(`app window shape: ${phase} ${toolkit} stylesheet matches`,
                written === css);
            check(`app window shape: ${phase} ${toolkit} uses 12 px glyphs with a 12% fill`,
                written === css && written.includes('background-size: 12px 12px;') &&
                written.includes(`background-color: ${fill};`));
            for (const name of WINDOW_GLYPH_FILES)
                check(`app window shape: ${phase} ${toolkit} ${name} matches`,
                    await read(`${config}/${toolkit}/${name}`) === windowGlyphSvg(name));
            check(`app window shape: ${phase} ${toolkit} imports colors before windows`,
                (await read(`${config}/${toolkit}/gtk.css`))?.includes(block(true, toolkit)));
        }
    };

    check('app window shape: on by default', settings.get_boolean(shapeKey) && settings.get_boolean(appsKey));
    try {
        checkLayout('on by default');
        await checkStylesheets('on by default');

        await toggle(shapeKey, false);
        for (const toolkit of toolkits) {
            check(`app window shape: off removes ${toolkit} stylesheet`, await read(`${config}/${toolkit}/${WINDOW_FILE}`) === null);
            for (const name of WINDOW_GLYPH_FILES)
                check(`app window shape: off removes ${toolkit} ${name}`, await read(`${config}/${toolkit}/${name}`) === null);
            const css = await read(`${config}/${toolkit}/gtk.css`);
            check(`app window shape: off keeps the ${toolkit} colors import`,
                css?.includes(block(false, toolkit)) && !css.includes(windowImport));
        }
        await toggle(shapeKey, true);
        await checkStylesheets('back on');

        await toggle(appsKey, false);
        for (const toolkit of toolkits) {
            check(`app window shape: Color apps off removes ${toolkit} stylesheet`,
                await read(`${config}/${toolkit}/${WINDOW_FILE}`) === null);
            for (const name of WINDOW_GLYPH_FILES)
                check(`app window shape: Color apps off removes ${toolkit} ${name}`, await read(`${config}/${toolkit}/${name}`) === null);
        }
    } finally {
        for (const [i, key] of keys.entries()) {
            if (saved[i])
                settings.set_value(key, saved[i]);
            else
                settings.reset(key);
        }
        await settle();
        if (savedMotion)
            motion.set_value('reduced-motion', savedMotion);
        else
            motion.reset('reduced-motion');
    }
    checkLayout('after settings are restored');
}
